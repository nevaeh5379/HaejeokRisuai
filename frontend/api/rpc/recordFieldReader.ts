import type { JsonValue, JsonObject } from "../../../shared/protocol/json.ts";
import { COALESCE_TTL_MS, RECORD_FIELD_CACHE_MAX } from "./wireProtocol.ts";
import { asJsonObject } from "./wireFields.ts";

/** Record domains served by field-level batched reads. */
export type RecordDomain = "character" | "group" | "chat" | "preset";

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

/** Active `(domain, id)` RPC batch whose response has not settled yet. */
interface InFlightRecordBatch {
  readonly domain: RecordDomain;
  readonly fields: ReadonlySet<string>;
  readonly promise: Promise<JsonObject | null>;
  invalidated: boolean;
}

/** Split of missing keys into keys covered by active RPCs and keys still needing a fetch. */
interface InFlightMatch {
  readonly waitList: Array<{
    readonly promise: Promise<JsonObject | null>;
    readonly keys: string[];
  }>;
  readonly uncachedKeys: string[];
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
 * 필드 캐시를 유지함.
 */
export class RecordFieldBatchReader {
  private readonly recordFieldCache = new Map<string, RecordFieldCacheEntry>();
  private readonly pendingRecordReads = new Map<string, PendingRecordBatch>();
  private readonly inFlightBatches = new Map<string, Set<InFlightRecordBatch>>();
  private uncachedDomains: ReadonlySet<string> = new Set();
  private recordBatchScheduled = false;
  private readonly readRecord: RecordRead;

  /**
   * Creates a reader backed by the given record field fetch function.
   * 레코드 필드 조회 함수에 기반한 리더를 생성함.
   *
   * @param readRecord - Union-field record RPC fetcher. 필드 합집합 레코드 RPC 조회기.
   */
  constructor(readRecord: RecordRead) {
    this.readRecord = readRecord;
  }

  /**
   * Reads only the requested fields of one record, coalescing concurrent
   * reads for the same `(domain, id)` pair.
   * 하나의 레코드에서 요청한 필드만 읽으며, 동일 `(domain, id)` 쌍에 대한
   * 동시 읽기를 병합함.
   *
   * @param domain - Target record domain. 대상 레코드 도메인.
   * @param id - Record identifier. 레코드 식별자.
   * @param keys - Requested field names. 요청한 필드 이름 목록.
   * @returns Partial record containing only the requested keys. 요청한 키만 담은 부분 레코드.
   */
  readFields(
    domain: RecordDomain,
    id: string,
    keys: readonly string[],
  ): Promise<JsonObject> {
    if (keys.length === 0) {
      return Promise.resolve({});
    }
    const batchKey = `${domain}:${id}`;
    const plan = this.collectPlan(batchKey, domain, id, keys);
    if (plan.missingKeys.length === 0) {
      return Promise.resolve(plan.cachedResult);
    }
    const inFlightMatch = this.matchInFlight(batchKey, plan.missingKeys);
    if (inFlightMatch.waitList.length === 0) {
      return this.enqueueMissing(plan);
    }
    return this.joinInFlightAndMissing(plan, inFlightMatch);
  }

  /**
   * Marks domains whose field caching is handled by an outer layer so this
   * reader skips retaining duplicate field entries while preserving microtask
   * batching and in-flight deduplication.
   * 상위 계층이 필드 캐싱을 담당하는 도메인을 지정해, 마이크로태스크 배치와
   * 진행 중 중복 제거는 유지하면서 중복 필드 캐시 보관을 건너뛰도록 설정함.
   *
   * @param domains - Root domain names owned by an outer cache. 상위 캐시가 담당하는 루트 도메인 이름 집합.
   */
  setUncachedDomains(domains: ReadonlySet<string>): void {
    this.uncachedDomains = new Set(domains);
    for (const [key, entry] of this.recordFieldCache) {
      if (this.uncachedDomains.has(entry.domainRoot)) {
        this.recordFieldCache.delete(key);
      }
    }
  }

  /**
   * Returns the number of cached record field entries currently retained.
   * 현재 보관 중인 캐시된 레코드 필드 항목 수를 반환함.
   *
   * @returns Cached record entry count. 캐시된 레코드 항목 수.
   */
  getCachedEntryCount(): number {
    return this.recordFieldCache.size;
  }

  /**
   * Evicts field cache entries and detaches in-flight batches belonging to one
   * root domain so subsequent reads never attach to stale responses.
   * 하나의 루트 도메인에 속한 필드 캐시 항목을 제거하고 진행 중 배치를
   * 분리하여 후속 읽기가 오래된 응답에 합류하지 않도록 함.
   *
   * @param root - Root domain name. 루트 도메인 이름.
   */
  invalidateDomain(root: string): void {
    for (const [key, entry] of this.recordFieldCache) {
      if (entry.domainRoot === root) {
        this.recordFieldCache.delete(key);
      }
    }
    for (const [key, batches] of this.inFlightBatches) {
      for (const batch of batches) {
        if (batch.domain === root) {
          batch.invalidated = true;
          batches.delete(batch);
        }
      }
      if (batches.size === 0) {
        this.inFlightBatches.delete(key);
      }
    }
  }

  /**
   * Clears the whole per-record field cache and detaches all in-flight batches.
   * 전체 레코드별 필드 캐시를 비우고 모든 진행 중 배치를 분리함.
   */
  clearCache(): void {
    this.recordFieldCache.clear();
    for (const batches of this.inFlightBatches.values()) {
      for (const batch of batches) {
        batch.invalidated = true;
      }
    }
    this.inFlightBatches.clear();
  }

  /**
   * Drops one field from every cached record entry belonging to `domain`
   * without evicting unrelated fields, and detaches overlapping in-flight batches.
   * `domain`에 속한 모든 캐시 레코드 항목에서 관련 없는 필드는 유지한 채
   * 단일 필드만 제거하고, 겹치는 진행 중 배치를 분리함.
   *
   * @param domain - Target record domain. 대상 레코드 도메인.
   * @param field - Field name to remove. 제거할 필드 이름.
   */
  removeDomainField(domain: RecordDomain, field: string): void {
    const keys = [field];
    const prefix = `${domain}:`;
    for (const entry of this.recordFieldCache.values()) {
      if (entry.domainRoot === domain) {
        entry.fields.delete(field);
      }
    }
    for (const cacheKey of [...this.inFlightBatches.keys()]) {
      if (cacheKey.startsWith(prefix)) {
        this.detachOverlappingInFlight(cacheKey, keys);
      }
    }
  }

  /**
   * Drops patched fields from one record's field cache entry and detaches any
   * overlapping in-flight batches before the mutation RPC is sent.
   * 변이 RPC 전송 전에 하나의 레코드 필드 캐시 항목에서 패치된 필드를
   * 제거하고 겹치는 진행 중 배치를 분리함.
   *
   * @param cacheKey - Record cache key. 레코드 캐시 키.
   * @param keys - Patched field names. 패치된 필드 이름 목록.
   */
  removeFields(cacheKey: string, keys: readonly string[]): void {
    const entry = this.recordFieldCache.get(cacheKey);
    if (entry) {
      for (const key of keys) {
        entry.fields.delete(key);
      }
    }
    this.detachOverlappingInFlight(cacheKey, keys);
  }

  /**
   * Writes a resolved record patch through to the field cache when the entry
   * is still fresh.
   * 엔트리가 아직 유효하다면 확인된 레코드 패치를 필드 캐시에 반영함.
   *
   * @param cacheKey - Record cache key. 레코드 캐시 키.
   * @param patch - Resolved patch fields. 확인된 패치 필드.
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
   * 재사용함.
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

  /**
   * Queues missing keys into the current microtask batch and merges them with
   * any already-cached fields.
   * 누락된 키를 현재 마이크로태스크 배치에 등록하고 이미 캐시된 필드와 병합함.
   */
  private enqueueMissing(plan: RecordReadPlan): Promise<JsonObject> {
    return new Promise<JsonObject>((resolve, reject) => {
      this.addWaiter(plan, {
        resolve: (fetched) => resolve({ ...plan.cachedResult, ...fetched }),
        reject,
      });
      this.scheduleFlush();
    });
  }

  /**
   * Matches missing keys against active in-flight batches for the same record.
   * 동일 레코드의 진행 중 배치와 누락된 키를 매칭함.
   */
  private matchInFlight(
    batchKey: string,
    missingKeys: readonly string[],
  ): InFlightMatch {
    const activeBatches = this.inFlightBatches.get(batchKey);
    if (!activeBatches || activeBatches.size === 0) {
      return { waitList: [], uncachedKeys: [...missingKeys] };
    }
    const grouped = new Map<Promise<JsonObject | null>, string[]>();
    const uncachedKeys: string[] = [];
    for (const key of missingKeys) {
      const owner = findInFlightOwner(activeBatches, key);
      if (!owner) {
        uncachedKeys.push(key);
        continue;
      }
      const bucket = grouped.get(owner.promise);
      if (bucket) {
        bucket.push(key);
      } else {
        grouped.set(owner.promise, [key]);
      }
    }
    const waitList = [...grouped.entries()].map(([promise, keys]) => ({
      promise,
      keys,
    }));
    return { waitList, uncachedKeys };
  }

  /**
   * Awaits matched in-flight batches and optionally fetches any remaining
   * uncached keys in a new microtask batch, then merges all slices.
   * 매칭된 진행 중 배치를 기다리고 남은 미캐시 키만 새 마이크로태스크 배치로
   * 조회한 뒤 모든 조각을 병합함.
   */
  private async joinInFlightAndMissing(
    plan: RecordReadPlan,
    match: InFlightMatch,
  ): Promise<JsonObject> {
    const pendingParts: Promise<JsonObject>[] = match.waitList.map(
      async ({ promise, keys }) => sliceFields(await promise, keys),
    );
    if (match.uncachedKeys.length > 0) {
      pendingParts.push(
        this.enqueueMissing({
          ...plan,
          cachedResult: {},
          missingKeys: match.uncachedKeys,
        }),
      );
    }
    const parts = await Promise.all(pendingParts);
    const merged: JsonObject = { ...plan.cachedResult };
    for (const part of parts) {
      for (const [key, value] of Object.entries(part)) {
        merged[key] = value;
      }
    }
    return merged;
  }

  /**
   * Detaches in-flight batches whose requested fields overlap with patched keys.
   * 패치된 키와 요청 필드가 겹치는 진행 중 배치를 분리함.
   */
  private detachOverlappingInFlight(
    cacheKey: string,
    keys: readonly string[],
  ): void {
    const batches = this.inFlightBatches.get(cacheKey);
    if (!batches) return;
    for (const batch of batches) {
      if (keys.some((key) => batch.fields.has(key))) {
        batch.invalidated = true;
        batches.delete(batch);
      }
    }
    if (batches.size === 0) {
      this.inFlightBatches.delete(cacheKey);
    }
  }

  /** Sends one union-field RPC for a pending batch. */
  private flushBatch(batch: PendingRecordBatch): void {
    const mergedFields = [...batch.fields].sort((a, b) => a.localeCompare(b));
    const cacheKey = `${batch.domain}:${batch.id}`;
    const rpcPromise = this.readRecord(batch.domain, batch.id, mergedFields)
      .then((fullRecord) => asJsonObject(fullRecord));
    const inFlight: InFlightRecordBatch = {
      domain: batch.domain,
      fields: new Set(mergedFields),
      promise: rpcPromise,
      invalidated: false,
    };
    this.trackInFlight(cacheKey, inFlight);

    void rpcPromise.then(
      (record) => {
        this.untrackInFlight(cacheKey, inFlight);
        if (record && !inFlight.invalidated) {
          this.mergeCache(cacheKey, batch.domain, mergedFields, record);
        }
        this.settleSuccess(batch, record);
      },
      (error) => {
        this.untrackInFlight(cacheKey, inFlight);
        this.settleError(batch, error);
      },
    );
  }

  /** Registers an active in-flight batch for `cacheKey`. */
  private trackInFlight(cacheKey: string, batch: InFlightRecordBatch): void {
    let set = this.inFlightBatches.get(cacheKey);
    if (!set) {
      set = new Set<InFlightRecordBatch>();
      this.inFlightBatches.set(cacheKey, set);
    }
    set.add(batch);
  }

  /** Removes a settled in-flight batch from `cacheKey`. */
  private untrackInFlight(cacheKey: string, batch: InFlightRecordBatch): void {
    const set = this.inFlightBatches.get(cacheKey);
    if (!set) return;
    set.delete(batch);
    if (set.size === 0) {
      this.inFlightBatches.delete(cacheKey);
    }
  }

  /**
   * Resolves each waiter with its requested slice of a successful record response.
   * 성공한 레코드 응답에서 각 대기자가 요청한 키만 잘라 전달함.
   */
  private settleSuccess(
    batch: PendingRecordBatch,
    record: JsonObject | null,
  ): void {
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
   * 용량 초과 시 가장 오래된 엔트리를 제거함.
   */
  private mergeCache(
    cacheKey: string,
    domain: RecordDomain,
    mergedFields: string[],
    record: JsonObject,
  ): void {
    if (this.uncachedDomains.has(domain)) return;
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
 * Finds a non-invalidated in-flight batch that is already fetching `key`.
 * 이미 `key`를 조회 중이며 무효화되지 않은 진행 중 배치를 찾음.
 *
 * @param batches - Active batches for one record. 하나의 레코드에 대한 진행 중 배치 집합.
 * @param key - Target field name. 대상 필드 이름.
 * @returns Matching batch or undefined. 일치하는 배치 또는 undefined.
 */
function findInFlightOwner(
  batches: ReadonlySet<InFlightRecordBatch>,
  key: string,
): InFlightRecordBatch | undefined {
  for (const batch of batches) {
    if (!batch.invalidated && batch.fields.has(key)) {
      return batch;
    }
  }
  return undefined;
}

/**
 * Slices the requested keys out of a decoded record, keeping only present
 * keys.
 * 디코딩된 레코드에서 요청한 키만 잘라내며 존재하는 키만 유지함.
 *
 * @param record - Decoded record object. 디코딩된 레코드 객체.
 * @param keys - Requested field names. 요청한 필드 이름 목록.
 * @returns Object with only the requested present keys. 요청된 존재 키만 담은 객체.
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
