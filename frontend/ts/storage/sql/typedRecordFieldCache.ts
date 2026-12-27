import {
  projectFields,
  withProperty,
} from "@risuai/drivers/common/fieldProjection";

/** Options configuring a typed per-record field cache. */
export interface TypedRecordFieldCacheOptions<T extends object> {
  readonly maxEntries: number;
  readonly createBase: () => T;
  readonly loadFields: (
    id: string,
    keys: [keyof T, ...(keyof T)[]],
  ) => Promise<Partial<T>>;
}

/** One queued waiter awaiting missing fields for a record ID. */
interface PendingFieldWaiter<T extends object> {
  readonly keys: readonly (keyof T)[];
  readonly onLoaded: (fetched: Partial<T>) => void;
  readonly onError: (error: unknown) => void;
}

/** Invalidation counters captured right before a storage read begins. */
interface InvalidationSnapshot<T extends object> {
  readonly clearEpoch: number;
  readonly fieldEpochs: ReadonlyMap<keyof T, number>;
}

/** Queued microtask batch collecting missing fields for one record ID. */
interface PendingRecordBatch<T extends object> {
  readonly id: string;
  readonly fields: Set<keyof T>;
  readonly waiters: Array<PendingFieldWaiter<T>>;
}

/**
 * Converts a non-empty key array into a tuple suitable for `read(id, ...keys)`.
 * 비어 있지 않은 키 배열을 `read(id, ...keys)`에 맞는 튜플로 변환함.
 *
 * @param keys - Candidate field keys. 후보 필드 키 목록.
 * @returns Non-empty key tuple, or null when empty. 비어 있지 않은 키 튜플 또는 빈 경우 null.
 */
function toNonEmptyKeyTuple<K>(keys: readonly K[]): [K, ...K[]] | null {
  const first = keys.at(0);
  if (first === undefined) return null;
  return [first, ...keys.slice(1)];
}

/**
 * Builds a typed `Pick<T, K>` projection from base defaults, cached values,
 * and freshly fetched fields.
 * 기본값, 캐시된 값, 새로 조회한 필드로 타입이 지정된 `Pick<T, K>` 투영을 구성함.
 *
 * @param base - Fresh default record base. 새 기본 레코드 객체.
 * @param keys - Requested field keys. 요청된 필드 키 목록.
 * @param cached - Previously cached field map. 기존 캐시된 필드 맵.
 * @param fetched - Newly loaded partial record. 새로 불러온 부분 레코드.
 * @returns Projected record containing only `keys`. `keys`만 담은 투영 레코드.
 */
function buildTypedProjection<T extends object, K extends keyof T>(
  base: T,
  keys: readonly K[],
  cached: ReadonlyMap<keyof T, T[keyof T] | undefined>,
  fetched?: Partial<T>,
): Pick<T, K> {
  let full = base;
  for (const key of keys) {
    if (fetched && Object.hasOwn(fetched, key)) {
      full = withProperty(full, String(key), fetched[key]);
      continue;
    }
    if (cached.has(key)) {
      full = withProperty(full, String(key), cached.get(key));
    }
  }
  return projectFields(full, keys);
}

/**
 * Bounded per-record field cache that coalesces concurrent reads for the same
 * record ID within one microtask and supports single-field invalidation.
 * 단일 마이크로태스크 내에서 동일 레코드 ID의 동시 읽기를 병합하고 단일 필드
 * 무효화를 지원하는 상한 기반 레코드별 필드 캐시.
 */
export class TypedRecordFieldCache<T extends object> {
  private readonly maxEntries: number;
  private readonly createBase: () => T;
  private readonly loadFields: (
    id: string,
    keys: [keyof T, ...(keyof T)[]],
  ) => Promise<Partial<T>>;
  private readonly entries = new Map<string, Map<keyof T, T[keyof T] | undefined>>();
  private readonly pendingBatches = new Map<string, PendingRecordBatch<T>>();
  private readonly fieldEpochs = new Map<keyof T, number>();
  private flushScheduled = false;
  private clearEpoch = 0;

  /**
   * Creates a typed per-record field cache with LRU capacity.
   * LRU 용량 제한이 있는 타입 기반 레코드별 필드 캐시를 생성함.
   *
   * @param options - Cache capacity, projection base factory, and loader. 캐시 용량, 투영 기본값 생성기, 로더.
   */
  constructor(options: TypedRecordFieldCacheOptions<T>) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.createBase = options.createBase;
    this.loadFields = options.loadFields;
  }

  /**
   * Reads only the requested keys for `id`, returning cached fields when
   * present and coalescing missing keys across concurrent callers.
   * `id`에 대해 요청된 키만 읽으며, 캐시된 필드를 재사용하고 누락된 키는
   * 동시 호출자 간에 병합하여 조회함.
   *
   * @param id - Record identifier. 레코드 식별자.
   * @param keys - Requested field keys. 요청된 필드 키 목록.
   * @returns Typed projection containing the requested keys. 요청된 키를 담은 타입 투영 객체.
   */
  async read<K extends keyof T>(
    id: string,
    keys: readonly [K, ...K[]],
  ): Promise<Pick<T, K>> {
    const cachedSnapshot = this.collectCachedSnapshot(id, keys);
    if (cachedSnapshot.missingKeys.length === 0) {
      return buildTypedProjection(
        this.createBase(),
        keys,
        cachedSnapshot.cachedFields,
      );
    }
    const fetched = await this.enqueueMissingFields(
      id,
      cachedSnapshot.missingKeys,
    );
    return buildTypedProjection(
      this.createBase(),
      keys,
      cachedSnapshot.cachedFields,
      fetched,
    );
  }

  /**
   * Removes a single field from every cached record without evicting other
   * cached fields on those records.
   * 캐시된 모든 레코드에서 다른 필드는 유지한 채 단일 필드만 제거함.
   *
   * @param field - Field key to evict. 제거할 필드 키.
   */
  removeField(field: keyof T): void {
    this.fieldEpochs.set(field, (this.fieldEpochs.get(field) ?? 0) + 1);
    for (const entry of this.entries.values()) {
      entry.delete(field);
    }
  }

  /**
   * Clears all cached record entries and invalidates in-flight cache writes.
   * 모든 캐시된 레코드 항목을 비우고 진행 중인 캐시 저장을 무효화함.
   */
  clear(): void {
    this.clearEpoch += 1;
    this.entries.clear();
  }

  /**
   * Splits requested keys into a snapshot of cached values and missing keys.
   * 요청된 키를 캐시된 값 스냅샷과 누락된 키 목록으로 분리함.
   */
  private collectCachedSnapshot<K extends keyof T>(
    id: string,
    keys: readonly K[],
  ): {
    cachedFields: Map<keyof T, T[keyof T] | undefined>;
    missingKeys: K[];
  } {
    const entry = this.touchEntry(id);
    const cachedFields = new Map<keyof T, T[keyof T] | undefined>();
    const missingKeys: K[] = [];
    for (const key of keys) {
      if (entry?.has(key)) {
        cachedFields.set(key, entry.get(key));
      } else {
        missingKeys.push(key);
      }
    }
    return { cachedFields, missingKeys };
  }

  /**
   * Looks up a cached entry and refreshes its LRU recency position.
   * 캐시 항목을 조회하고 LRU 최신 순서를 갱신함.
   */
  private touchEntry(id: string): Map<keyof T, T[keyof T] | undefined> | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.entries.delete(id);
    this.entries.set(id, entry);
    return entry;
  }

  /**
   * Queues missing keys into the current microtask batch for `id`.
   * `id`에 대한 누락 키를 현재 마이크로태스크 배치에 등록함.
   */
  private enqueueMissingFields(
    id: string,
    missingKeys: readonly (keyof T)[],
  ): Promise<Partial<T>> {
    return new Promise<Partial<T>>((onLoaded, onError) => {
      let batch = this.pendingBatches.get(id);
      if (!batch) {
        batch = { id, fields: new Set<keyof T>(), waiters: [] };
        this.pendingBatches.set(id, batch);
      }
      for (const key of missingKeys) {
        batch.fields.add(key);
      }
      batch.waiters.push({ keys: missingKeys, onLoaded, onError });
      this.scheduleFlush();
    });
  }

  /**
   * Schedules flushing all pending batches once per microtask.
   * 대기 중인 모든 배치를 마이크로태스크당 한 번 비우도록 예약함.
   */
  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushPendingBatches();
    });
  }

  /**
   * Flushes all queued batches into underlying storage reads.
   * 대기 중인 모든 배치를 하위 저장소 읽기로 실행함.
   */
  private flushPendingBatches(): void {
    this.flushScheduled = false;
    const batches = [...this.pendingBatches.values()];
    this.pendingBatches.clear();
    for (const batch of batches) {
      this.executeBatch(batch);
    }
  }

  /**
   * Executes one coalesced batch read and delivers results to its waiters.
   * 병합된 단일 배치 읽기를 실행하고 결과를 대기자에게 전달함.
   */
  private executeBatch(batch: PendingRecordBatch<T>): void {
    const mergedKeys = toNonEmptyKeyTuple([...batch.fields]);
    if (!mergedKeys) {
      for (const waiter of batch.waiters) waiter.onLoaded({});
      return;
    }
    const snapshot: InvalidationSnapshot<T> = {
      clearEpoch: this.clearEpoch,
      fieldEpochs: new Map<keyof T, number>(
        mergedKeys.map((key) => [key, this.fieldEpochs.get(key) ?? 0]),
      ),
    };
    void this.loadFields(batch.id, mergedKeys).then(
      (fetched) => {
        this.storeLoadedFields(batch.id, mergedKeys, fetched, snapshot);
        for (const waiter of batch.waiters) waiter.onLoaded(fetched);
      },
      (error) => {
        for (const waiter of batch.waiters) waiter.onError(error);
      },
    );
  }

  /**
   * Stores fetched fields into the bounded LRU cache when no intervening
   * invalidation occurred.
   * 중간 무효화가 없었던 경우 조회된 필드를 상한 LRU 캐시에 저장함.
   */
  private storeLoadedFields(
    id: string,
    keys: readonly (keyof T)[],
    fetched: Partial<T>,
    snapshot: InvalidationSnapshot<T>,
  ): void {
    if (this.clearEpoch !== snapshot.clearEpoch) return;
    const entry = this.getOrCreateEntry(id);
    for (const key of keys) {
      const currentFieldEpoch = this.fieldEpochs.get(key) ?? 0;
      if (currentFieldEpoch !== snapshot.fieldEpochs.get(key)) continue;
      entry.set(key, fetched[key]);
    }
  }

  /**
   * Returns an existing cache entry or allocates one, evicting the oldest
   * entry when capacity is reached.
   * 기존 캐시 항목을 반환하거나 새 항목을 생성하며, 용량 도달 시 가장 오래된
   * 항목을 제거함.
   */
  private getOrCreateEntry(id: string): Map<keyof T, T[keyof T] | undefined> {
    const existing = this.touchEntry(id);
    if (existing) return existing;
    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    const fresh = new Map<keyof T, T[keyof T] | undefined>();
    this.entries.set(id, fresh);
    return fresh;
  }
}
