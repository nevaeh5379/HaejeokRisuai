import type { JsonValue, JsonObject } from "../../../shared/protocol/json.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import { withProperty } from "../../../drivers/common/fieldProjection.ts";
import {
  HEAVY_SETTING_KEYS,
  SETTING_BATCH_CHUNK_SIZE,
  SETTING_KEY_CACHE_MAX,
} from "./wireProtocol.ts";

/** One queued caller waiting for its missing setting keys to be fetched. */
interface SettingWaiter {
  keys: readonly string[];
  resolve: (result: JsonObject) => void;
  reject: (reason: unknown) => void;
}

/** Cached, in-flight, and missing keys for one batched settings read. */
interface SettingReadPlan {
  inFlight: Array<[string, Promise<JsonValue | undefined>]>;
  missing: string[];
}

/** Fetches one chunk of setting keys through the storage RPC layer. */
export type SettingFetch = (keys: readonly string[]) => Promise<JsonObject>;

/**
 * Reads one JSON property, widening the index-signature type to include
 * absent keys as `undefined`.
 * JSON 속성 하나를 읽으며 인덱스 시그니처 타입을 absent 키가 `undefined`인
 * 형태로 넓힙니다.
 *
 * @param obj - Source JSON object. 원본 JSON 객체.
 * @param key - Property key. 속성 키.
 * @returns Property value, or undefined when absent. 속성 값 또는 없을 경우 undefined.
 */
function jsonProperty(
  obj: JsonObject,
  key: string,
): JsonValue | undefined {
  return obj[key];
}

/**
 * Projects decoded JSON setting values for the requested keys onto a partial
 * setting map.
 * 요청된 키의 디코딩된 JSON 설정 값을 부분 설정 맵에 투영함.
 */
function toPartialSettings<K extends keyof SettingFields>(
  values: JsonObject,
  keys: readonly K[],
): Partial<Pick<SettingFields, K>> {
  let projected: Partial<Pick<SettingFields, K>> = {};
  for (const key of keys) {
    const name = String(key);
    if (Object.hasOwn(values, name)) {
      projected = withProperty(projected, name, values[name]);
    }
  }
  return projected;
}

/**
 * Batches concurrent `setting.get` and `setting.getMany` calls into chunked
 * `setting.getMany` RPCs, keeps lightweight scalar keys cached (never heavy
 * deferred payloads), and deduplicates overlapping in-flight reads per key.
 * 동시 발생하는 `setting.get`과 `setting.getMany` 호출을 청크 단위
 * `setting.getMany` RPC로 병합하고, 경량 설정 키만 캐시하며(대용량 지연
 * 페이로드는 캐시하지 않음), 동일 키의 진행 중 조회를 중복 제거함.
 */
export class SettingBatchReader {
  private readonly settingKeyCache = new Map<string, JsonValue | undefined>();
  private readonly inFlightSettingKeys = new Map<
    string,
    Promise<JsonValue | undefined>
  >();
  private pendingSettingKeys = new Set<string>();
  private pendingSettingResolvers: SettingWaiter[] = [];
  private settingBatchScheduled = false;
  private cachingEnabled = true;
  private readonly fetchSettings: SettingFetch;

  /**
   * Creates a reader backed by the given chunked setting fetch function.
   * 청크 단위 설정 조회 함수에 기반한 리더를 생성함.
   *
   * @param fetchSettings - Chunked `setting.getMany` RPC fetcher. 청크 단위 `setting.getMany` RPC 조회기.
   */
  constructor(fetchSettings: SettingFetch) {
    this.fetchSettings = fetchSettings;
  }

  /**
   * Reads the given setting keys, merging cache hits, in-flight reads, and
   * one queued batch fetch into a single result.
   * 지정된 설정 키를 읽으며, 캐시 적중·진행 중 읽기·대기 배치 조회를
   * 하나의 결과로 병합함.
   *
   * @param keys - Setting keys to read. 읽을 설정 키 목록.
   * @returns Partial map of found keys to their values. 조회된 키-값 부분 맵.
   */
  readBatched<K extends keyof SettingFields>(
    keys: readonly K[],
  ): Promise<Partial<Pick<SettingFields, K>>> {
    if (keys.length === 0) {
      return Promise.resolve({});
    }
    const result: JsonObject = {};
    const plan = this.planReads(keys, result);
    if (plan.missing.length === 0 && plan.inFlight.length === 0) {
      return Promise.resolve(toPartialSettings(result, keys));
    }
    const batchPart =
      plan.missing.length === 0
        ? Promise.resolve()
        : this.enqueueBatch(plan.missing, result);
    return Promise.all([
      this.awaitInFlight(plan.inFlight, result),
      batchPart,
    ]).then(() => toPartialSettings(result, keys));
  }

  /**
   * Enables or disables local key caching while keeping chunked batching and
   * in-flight deduplication active.
   * 청크 단위 배치와 진행 중 중복 제거는 유지하면서 로컬 키 캐시 저장 여부를
   * 전환함.
   *
   * @param enabled - Whether to retain fetched scalar keys in memory. 조회한 스칼라 키를 메모리에 보관할지 여부.
   */
  setCachingEnabled(enabled: boolean): void {
    this.cachingEnabled = enabled;
    if (!enabled) {
      this.settingKeyCache.clear();
    }
  }

  /**
   * Returns the number of scalar setting keys currently cached in memory.
   * 현재 메모리에 캐시된 스칼라 설정 키 수를 반환함.
   *
   * @returns Cached setting key count. 캐시된 설정 키 수.
   */
  getCachedEntryCount(): number {
    return this.settingKeyCache.size;
  }

  /**
   * Forgets one setting key so the next read refetches it from the server.
   * 하나의 설정 키를 캐시에서 삭제해 다음 읽기 때 서버에서 다시 조회하게 함.
   *
   * @param key - Setting key to forget. 삭제할 설정 키.
   */
  forget(key: string): void {
    this.settingKeyCache.delete(key);
    this.inFlightSettingKeys.delete(key);
  }

  /** Clears every cached setting value and in-flight key entry. */
  clearAll(): void {
    this.settingKeyCache.clear();
    this.inFlightSettingKeys.clear();
  }

  /**
   * Splits the requested keys into cached hits, in-flight reads, and keys
   * that must be fetched, filling cached values into `result`.
   * 요청된 키를 캐시 적중·진행 중 읽기·조회가 필요한 키로 나누고, 캐시된
   * 값을 `result`에 채웁니다.
   */
  private planReads<K extends keyof SettingFields>(
    keys: readonly K[],
    result: JsonObject,
  ): SettingReadPlan {
    const plan: SettingReadPlan = { inFlight: [], missing: [] };
    for (const key of keys) {
      const k: string = key;
      if (
        this.cachingEnabled &&
        !HEAVY_SETTING_KEYS.has(k) &&
        this.settingKeyCache.has(k)
      ) {
        const cached = this.settingKeyCache.get(k);
        if (cached !== undefined) result[k] = cached;
        continue;
      }
      const existing = this.inFlightSettingKeys.get(k);
      if (existing) plan.inFlight.push([k, existing]);
      else plan.missing.push(k);
    }
    return plan;
  }

  /** Awaits in-flight key reads, merging found values into `result`. */
  private awaitInFlight(
    entries: Array<[string, Promise<JsonValue | undefined>]>,
    result: JsonObject,
  ): Promise<void> {
    if (entries.length === 0) return Promise.resolve();
    return Promise.all(
      entries.map(async ([k, promise]) => {
        const val = await promise;
        if (val !== undefined) result[k] = val;
      }),
    ).then(() => undefined);
  }

  /**
   * Queues the missing keys behind one batch fetch and schedules its flush
   * on the next microtask.
   * 조회가 필요한 키를 단일 배치 조회 뒤에 대기시키고, 다음 마이크로태스크에서
   * 플러시를 예약함.
   */
  private enqueueBatch(missing: string[], result: JsonObject): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      for (const k of missing) {
        this.pendingSettingKeys.add(k);
      }
      this.pendingSettingResolvers.push({
        keys: missing,
        resolve: (fetched) => {
          for (const k of missing) {
            const val = jsonProperty(fetched, k);
            if (val !== undefined) result[k] = val;
          }
          resolve();
        },
        reject,
      });
      this.scheduleFlush();
    });
  }

  /** Schedules the pending batch flush once per turn. */
  private scheduleFlush(): void {
    if (this.settingBatchScheduled) return;
    this.settingBatchScheduled = true;
    queueMicrotask(() => {
      void this.flush();
    });
  }

  /**
   * Flushes all queued setting keys in chunked `setting.getMany` RPC calls
   * and resolves or rejects every waiting caller.
   * 대기 중인 모든 설정 키를 청크 단위 `setting.getMany` RPC로 일괄 조회해
   * 대기 호출자들에게 반환하거나 거부함.
   */
  private async flush(): Promise<void> {
    this.settingBatchScheduled = false;
    const keys = [...this.pendingSettingKeys];
    const waiters = this.pendingSettingResolvers;
    this.pendingSettingResolvers = [];
    this.pendingSettingKeys = new Set();
    if (keys.length === 0 || waiters.length === 0) return;

    const registered = new Map<string, Promise<JsonValue | undefined>>();
    const combined: JsonObject = {};
    try {
      for (let i = 0; i < keys.length; i += SETTING_BATCH_CHUNK_SIZE) {
        const chunk = keys.slice(i, i + SETTING_BATCH_CHUNK_SIZE);
        await this.fetchChunk(chunk, combined, registered);
      }
      for (const waiter of waiters) {
        waiter.resolve(combined);
      }
    } catch (error) {
      for (const waiter of waiters) {
        waiter.reject(error);
      }
    } finally {
      this.cleanupRegistered(registered);
    }
  }

  /**
   * Fetches one chunk, registers per-key in-flight promises before awaiting,
   * and merges the partial response into the combined result.
   * 청크 하나를 조회하고, 대기가 시작되기 전에 키별 진행 중 프로미스를
   * 등록한 뒤 부분 응답을 병합 결과에 병합함.
   */
  private async fetchChunk(
    chunk: string[],
    combined: JsonObject,
    registered: Map<string, Promise<JsonValue | undefined>>,
  ): Promise<void> {
    const chunkPromise = this.fetchSettings(chunk);
    for (const k of chunk) {
      const keyPromise = chunkPromise.then((partial) => partial[k]);
      // Avoid unhandled rejections on per-key derived promises when callers fail.
      // 호출자 실패 시 키별 파생 프로미스의 미처리 거부 방지.
      void keyPromise.catch(() => {});
      this.inFlightSettingKeys.set(k, keyPromise);
      registered.set(k, keyPromise);
    }
    const partial = await chunkPromise;
    for (const k of chunk) {
      this.settleKey(k, partial, combined, registered);
    }
  }

  /**
   * Merges one fetched key into the combined result and refreshes the key
   * cache when the in-flight entry still belongs to this flush.
   * 조회된 키 하나를 병합 결과에 병합하고, 진행 중 항목이 아직 이번 플러시 것이라면
   * 키 캐시를 갱신함.
   */
  private settleKey(
    k: string,
    partial: JsonObject,
    combined: JsonObject,
    registered: Map<string, Promise<JsonValue | undefined>>,
  ): void {
    const val = jsonProperty(partial, k);
    if (val !== undefined) combined[k] = val;
    const ownPromise = registered.get(k);
    const stillValid =
      ownPromise !== undefined &&
      this.inFlightSettingKeys.get(k) === ownPromise;
    if (this.cachingEnabled && stillValid && !HEAVY_SETTING_KEYS.has(k)) {
      this.cacheValue(k, val);
    }
  }

  /**
   * Stores a lightweight key value in the bounded key cache, evicting the
   * oldest entry at capacity.
   * 경량 키 값을 상한이 있는 키 캐시에 저장하고, 용량 초과 시 가장 오래된
   * 항목을 제거함.
   */
  private cacheValue(k: string, val: JsonValue | undefined): void {
    if (
      !this.settingKeyCache.has(k) &&
      this.settingKeyCache.size >= SETTING_KEY_CACHE_MAX
    ) {
      const oldest = this.settingKeyCache.keys().next().value;
      if (oldest !== undefined) this.settingKeyCache.delete(oldest);
    }
    this.settingKeyCache.set(k, val);
  }

  /** Removes per-key in-flight entries still owned by the finished flush. */
  private cleanupRegistered(
    registered: Map<string, Promise<JsonValue | undefined>>,
  ): void {
    for (const [k, ownPromise] of registered) {
      if (this.inFlightSettingKeys.get(k) === ownPromise) {
        this.inFlightSettingKeys.delete(k);
      }
    }
  }
}
