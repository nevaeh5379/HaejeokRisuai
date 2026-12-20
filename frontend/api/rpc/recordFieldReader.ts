import type { JsonValue, JsonObject } from "../../../shared/protocol/json.ts";
import { COALESCE_TTL_MS, RECORD_FIELD_CACHE_MAX } from "./wireProtocol.ts";
import { projectWireValue } from "./wireProjection.ts";
import { asJsonObject } from "./wireFields.ts";

/** Record domains served by field-level batched reads. */
export type RecordDomain = "character" | "group" | "chat";

/** Fetches the union of requested fields for one record. */
export type RecordRead = (
  domain: RecordDomain,
  id: string,
  fields: readonly string[],
) => Promise<JsonValue | undefined>;

/** One bounded per-record field cache entry. */
interface RecordFieldCacheEntry {
  domainRoot: string;
  expiresAt: number;
  fields: Map<string, JsonValue | undefined>;
}

/** One queued caller waiting for its missing record fields. */
interface RecordWaiter {
  keys: readonly string[];
  resolve: (result: JsonObject) => void;
  reject: (reason: unknown) => void;
}

/** Queued `(domain, id)` batch waiting to be flushed as one RPC. */
interface PendingRecordBatch {
  domain: RecordDomain;
  id: string;
  fields: Set<string>;
  waiters: RecordWaiter[];
}

/** Cached fields plus missing keys for one batched record read. */
interface RecordReadPlan {
  batchKey: string;
  domain: RecordDomain;
  id: string;
  cachedResult: JsonObject;
  missingKeys: string[];
}

/** Cached slice of a record read: found values plus keys still missing. */
interface CachedSlice {
  cachedResult: JsonObject;
  missingKeys: string[];
}

/** Resolver/rejecter pair handed to a queued record read waiter. */
interface RecordSettle {
  resolve: (result: JsonObject) => void;
  reject: (reason: unknown) => void;
}

/**
 * Coalesces concurrent `character.read`, `group.read`, and `chat.read` calls
 * targeting the same record ID within a single microtask into one RPC
 * requesting the union of their columns, then slices each caller's requested
 * keys and maintains a bounded per-record field cache.
 * 단일 마이크로태스크 내에서 동일 레코드 ID를 대상으로 발생하는 동시
 * `character.read`·`group.read`·`chat.read` 호출을 컬럼 합집합 단일 RPC로
 * 병합한 뒤 각 호출자가 요청한 키만 잘라 반환하고, 상한이 있는 레코드별
 * 필드 캐시를 유지합니다.
 */
export class RecordFieldBatchReader {
  private readonly recordFieldCache = new Map<string, RecordFieldCacheEntry>();
  private readonly pendingRecordReads = new Map<string, PendingRecordBatch>();
  private recordBatchScheduled = false;
  private readonly readRecord: RecordRead;

  /**
   * Creates a reader backed by the given record field fetch function.
   * 레코드 필드 조회 함수에 기반한 리더를 생성합니다.
   *
   * @param readRecord - Union-field record RPC fetcher. 필드 합집합 레코드 RPC 조회기입니다.
   */
  constructor(readRecord: RecordRead) {
    this.readRecord = readRecord;
  }

  /**
   * Reads only the requested fields of one record, coalescing concurrent
   * reads for the same `(domain, id)` pair.
   * 하나의 레코드에서 요청한 필드만 읽으며, 동일 `(domain, id)` 쌍에 대한
   * 동시 읽기를 병합합니다.
   *
   * @param domain - Target record domain. 대상 레코드 도메인입니다.
   * @param id - Record identifier. 레코드 식별자입니다.
   * @param keys - Requested field names. 요청한 필드 이름 목록입니다.
   * @returns Partial record containing only the requested keys. 요청한 키만 담은 부분 레코드입니다.
   */
  readFields<T extends object>(
    domain: RecordDomain,
    id: string,
    keys: readonly string[],
  ): Promise<T> {
    if (keys.length === 0) {
      return Promise.resolve(projectWireValue<T>({}));
    }
    const batchKey = `${domain}:${id}`;
    const plan = this.collectPlan(batchKey, domain, id, keys);
    if (plan.missingKeys.length === 0) {
      return Promise.resolve(projectWireValue<T>(plan.cachedResult));
    }
    return new Promise<T>((resolve, reject) => {
      this.addWaiter(plan, {
        resolve: (fetched) =>
          resolve(
            projectWireValue<T>({ ...plan.cachedResult, ...fetched }),
          ),
        reject,
      });
      this.scheduleFlush();
    });
  }

  /**
   * Evicts field cache entries belonging to one root domain.
   * 하나의 루트 도메인에 속한 필드 캐시 항목을 제거합니다.
   *
   * @param root - Root domain name. 루트 도메인 이름입니다.
   */
  invalidateDomain(root: string): void {
    for (const [key, entry] of this.recordFieldCache) {
      if (entry.domainRoot === root) {
        this.recordFieldCache.delete(key);
      }
    }
  }

  /** Clears the whole per-record field cache. */
  clearCache(): void {
    this.recordFieldCache.clear();
  }

  /**
   * Drops patched fields from one record's field cache entry before the
   * mutation RPC is sent.
   * 변이 RPC 전송 전에 하나의 레코드 필드 캐시 항목에서 패치된 필드를 제거합니다.
   *
   * @param cacheKey - Record cache key. 레코드 캐시 키입니다.
   * @param keys - Patched field names. 패치된 필드 이름 목록입니다.
   */
  removeFields(cacheKey: string, keys: readonly string[]): void {
    const entry = this.recordFieldCache.get(cacheKey);
    if (!entry) return;
    for (const key of keys) {
      entry.fields.delete(key);
    }
  }

  /**
   * Writes a resolved record patch through to the field cache when the entry
   * is still fresh.
   * 엔트리가 아직 유효하다면 확인된 레코드 패치를 필드 캐시에 반영합니다.
   *
   * @param cacheKey - Record cache key. 레코드 캐시 키입니다.
   * @param patch - Resolved patch fields. 확인된 패치 필드입니다.
   */
  applyPatch(cacheKey: string, patch: JsonObject): void {
    const entry = this.recordFieldCache.get(cacheKey);
    if (!entry || entry.expiresAt <= Date.now()) return;
    for (const [key, value] of Object.entries(patch)) {
      entry.fields.set(key, value);
    }
  }

  /**
   * Splits requested keys into cached hits and missing keys, reusing a fresh
   * cache entry when available.
   * 요청된 키를 캐시 적중과 누락 키로 나누며, 최신 캐시 엔트리가 있으면
   * 재사용합니다.
   */
  private collectPlan(
    batchKey: string,
    domain: RecordDomain,
    id: string,
    keys: readonly string[],
  ): RecordReadPlan {
    const entry = this.recordFieldCache.get(batchKey);
    if (entry && entry.expiresAt > Date.now()) {
      const slice = this.sliceCached(keys, entry);
      return { batchKey, domain, id, ...slice };
    }
    if (entry) this.recordFieldCache.delete(batchKey);
    return {
      batchKey,
      domain,
      id,
      cachedResult: {},
      missingKeys: [...keys],
    };
  }

  /**
   * Slices one fresh cache entry into found values and missing keys.
   * 하나의 최신 캐시 엔트리를 조회된 값과 누락 키로 나눕니다.
   */
  private sliceCached(
    keys: readonly string[],
    entry: RecordFieldCacheEntry,
  ): CachedSlice {
    const cachedResult: JsonObject = {};
    const missingKeys: string[] = [];
    for (const key of keys) {
      if (!entry.fields.has(key)) {
        missingKeys.push(key);
        continue;
      }
      const val = entry.fields.get(key);
      if (val !== undefined) cachedResult[key] = val;
    }
    return { cachedResult, missingKeys };
  }

  /** Adds one waiter to the pending `(domain, id)` batch. */
  private addWaiter(plan: RecordReadPlan, settle: RecordSettle): void {
    let entry = this.pendingRecordReads.get(plan.batchKey);
    if (!entry) {
      entry = {
        domain: plan.domain,
        id: plan.id,
        fields: new Set<string>(),
        waiters: [],
      };
      this.pendingRecordReads.set(plan.batchKey, entry);
    }
    for (const key of plan.missingKeys) {
      entry.fields.add(key);
    }
    entry.waiters.push({
      keys: plan.missingKeys,
      resolve: settle.resolve,
      reject: settle.reject,
    });
  }

  /** Schedules the pending batch flush once per microtask. */
  private scheduleFlush(): void {
    if (this.recordBatchScheduled) return;
    this.recordBatchScheduled = true;
    queueMicrotask(() => {
      this.flush();
    });
  }

  /** Takes all pending batches out of the queue. */
  private flush(): void {
    this.recordBatchScheduled = false;
    const batches = [...this.pendingRecordReads.values()];
    this.pendingRecordReads.clear();
    for (const batch of batches) {
      this.flushBatch(batch);
    }
  }

  /** Sends one union-field RPC for a pending batch. */
  private flushBatch(batch: PendingRecordBatch): void {
    const mergedFields = [...batch.fields].sort();
    const cacheKey = `${batch.domain}:${batch.id}`;
    void this.readRecord(batch.domain, batch.id, mergedFields).then(
      (fullRecord) =>
        this.settleSuccess(cacheKey, batch, mergedFields, fullRecord),
      (error) => {
        this.settleError(batch, error);
      },
    );
  }

  /**
   * Merges a successful record response into the field cache and slices each
   * waiter's requested keys.
   * 성공한 레코드 응답을 필드 캐시에 병합하고 각 대기자가 요청한 키만 잘라
   * 전달합니다.
   */
  private settleSuccess(
    cacheKey: string,
    batch: PendingRecordBatch,
    mergedFields: string[],
    fullRecord: JsonValue | undefined,
  ): void {
    const record = asJsonObject(fullRecord);
    if (record) {
      this.mergeCache(cacheKey, batch.domain, mergedFields, record);
    }
    for (const waiter of batch.waiters) {
      waiter.resolve(sliceFields(record, waiter.keys));
    }
  }

  /** Rejects every waiter of a failed batch. */
  private settleError(batch: PendingRecordBatch, error: unknown): void {
    for (const waiter of batch.waiters) {
      waiter.reject(error);
    }
  }

  /**
   * Merges fetched fields into the bounded per-record cache, extending the
   * entry expiry and evicting the oldest entry at capacity.
   * 조회된 필드를 상한이 있는 레코드별 캐시에 병합하며, 엔트리 만료를 연장하고
   * 용량 초과 시 가장 오래된 엔트리를 제거합니다.
   */
  private mergeCache(
    cacheKey: string,
    domain: RecordDomain,
    mergedFields: string[],
    record: JsonObject,
  ): void {
    const entry = this.touchCacheEntry(cacheKey, domain);
    for (const key of mergedFields) {
      entry.fields.set(key, key in record ? record[key] : undefined);
    }
  }

  /** Returns the live cache entry for a record, creating it when stale. */
  private touchCacheEntry(
    cacheKey: string,
    domain: RecordDomain,
  ): RecordFieldCacheEntry {
    const now = Date.now();
    const existing = this.recordFieldCache.get(cacheKey);
    if (existing && existing.expiresAt > now) {
      existing.expiresAt = now + COALESCE_TTL_MS;
      return existing;
    }
    if (!existing && this.recordFieldCache.size >= RECORD_FIELD_CACHE_MAX) {
      const oldest = this.recordFieldCache.keys().next().value;
      if (oldest !== undefined) this.recordFieldCache.delete(oldest);
    }
    const fresh: RecordFieldCacheEntry = {
      domainRoot: domain,
      expiresAt: now + COALESCE_TTL_MS,
      fields: new Map<string, JsonValue | undefined>(),
    };
    this.recordFieldCache.set(cacheKey, fresh);
    return fresh;
  }
}

/**
 * Slices the requested keys out of a decoded record, keeping only present
 * keys.
 * 디코딩된 레코드에서 요청한 키만 잘라내며 존재하는 키만 유지합니다.
 *
 * @param record - Decoded record object. 디코딩된 레코드 객체입니다.
 * @param keys - Requested field names. 요청한 필드 이름 목록입니다.
 * @returns Object with only the requested present keys. 요청된 존재 키만 담은 객체입니다.
 */
function sliceFields(
  record: JsonObject | null,
  keys: readonly string[],
): JsonObject {
  const sliced: JsonObject = {};
  if (!record) return sliced;
  for (const key of keys) {
    if (key in record) {
      sliced[key] = record[key];
    }
  }
  return sliced;
}
