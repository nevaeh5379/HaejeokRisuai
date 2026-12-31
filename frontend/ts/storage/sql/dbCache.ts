import { toBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import {
  projectFields,
  withProperty,
} from "@risuai/drivers/common/fieldProjection";
import { BoundedCache } from "../../memory/boundedCache";
import { InFlightGroup } from "./inFlight";

/** Configuration for a `DBCache` instance. */
export interface DBCacheOptions {
  /** Maximum number of retained entries. 보관할 최대 항목 수. */
  readonly maxEntries: number;
}

/** Loader options for a single `DBCache` entry. */
export interface DBCacheLoadOptions<V> {
  /** Dependency tags invalidated by storage events. 저장소 이벤트로 무효화할 의존 태그. */
  readonly tags: readonly string[];
  /** Loads the value on a cache miss. 캐시 미스 시 값을 불러옴. */
  readonly load: () => Promise<V>;
  /** Optional predicate deciding whether a loaded value should be cached. 불러온 값을 캐시할지 결정하는 선택적 조건 함수. */
  readonly shouldCache?: (value: V) => boolean;
}

/** Typed view sharing a parent `DBCache`'s LRU capacity and tag invalidation. */
export interface DBCacheView<V> {
  /** Returns a cached value or loads it once while sharing concurrent requests. 캐시 값을 반환하거나 동시 요청을 공유해 한 번만 불러옴. */
  get(key: string, options: DBCacheLoadOptions<V>): Promise<V>;
}

/** Configuration for a typed field group inside `DBCache`. */
export interface DBCacheFieldsOptions<T extends object> {
  /** Domain namespace used for keys and tags. 키와 태그에 사용할 도메인 네임스페이스. */
  readonly namespace: string;
  /** Optional chunk size for large batch loads. 대용량 배치 조회 시 사용할 선택적 청크 크기. */
  readonly chunkSize?: number;
  /** Optional predicate skipping cache retention for heavy fields. 대용량 필드의 캐시 저장을 건너뛰는 선택적 조건 함수. */
  readonly skipCache?: (key: string) => boolean;
  /** Batch loader invoked for missing keys of one record ID. 하나의 레코드 ID에서 누락된 키들을 불러오는 배치 로더. */
  readonly load: (
    id: string,
    keys: [keyof T, ...(keyof T)[]],
  ) => Promise<Partial<T>>;
}

/** Patch map accepted by `DBCacheFields.write`, allowing `null` to clear a field. */
export type DBCacheFieldPatch<T extends object> = {
  [K in keyof T]?: T[K] | null;
};

/** Typed field accessor backed by a parent `DBCache`. */
export interface DBCacheFields<T extends object> {
  /** Reads requested keys and projects them onto `base()`. 요청된 키를 읽어 `base()`에 투영함. */
  read<K extends keyof T>(
    id: string,
    keys: readonly [K, ...K[]],
    base: () => T,
  ): Promise<Pick<T, K>>;
  /** Reads requested keys and returns only defined properties. 요청된 키를 읽어 정의된 속성만 반환함. */
  readPartial<K extends keyof T>(
    id: string,
    keys: readonly K[],
  ): Promise<Partial<Pick<T, K>>>;
  /** Evicts patched fields and detaches overlapping in-flight reads before a write. 쓰기 전에 패치된 필드를 제거하고 겹치는 진행 중 읽기를 분리함. */
  drop(id: string, patch: DBCacheFieldPatch<T>): void;
  /** Writes confirmed patch fields directly into `DBCache`, dropping `null` and `undefined` entries so cleared or omitted values reload from storage. 확정된 패치 필드를 `DBCache`에 직접 반영하며, `null` 및 `undefined` 항목은 제거해 초기화되거나 생략된 값이 저장소에서 다시 읽히도록 함. */
  write(id: string, patch: DBCacheFieldPatch<T>): void;
}

interface CacheSlot {
  readonly tags: readonly string[];
  readonly onEvict: () => void;
}

interface PendingFieldWaiter<T extends object> {
  readonly onLoaded: (fetched: Partial<T>) => void;
  readonly onError: (error: Error) => void;
}

interface PendingFieldBatch<T extends object> {
  readonly id: string;
  readonly fields: Set<keyof T>;
  readonly waiters: Array<PendingFieldWaiter<T>>;
}

interface PartitionedFieldKeys<T extends object, K extends keyof T> {
  readonly cached: Map<K, T[keyof T] | undefined>;
  readonly inFlight: Array<[K, Promise<T[keyof T] | undefined>]>;
  readonly missing: K[];
}

/**
 * Builds the standard dependency tags for a single cached field.
 * 단일 캐시 필드의 표준 의존 태그 목록을 생성함.
 */
function buildFieldTags(
  namespace: string,
  id: string,
  field: string,
): readonly string[] {
  return [namespace, `${namespace}:${id}`, `${namespace}:field:${field}`];
}

/**
 * Builds the canonical cache entry key for one field of one record.
 * 하나의 레코드 필드에 대한 정규 캐시 항목 키를 생성함.
 */
function buildFieldEntryKey(namespace: string, id: string, field: string): string {
  return `${namespace}\u0000${id}\u0000${field}`;
}

/**
 * Converts a non-empty key array into a non-empty tuple.
 * 비어 있지 않은 키 배열을 비어 있지 않은 튜플로 변환함.
 */
function toNonEmptyTuple<K>(keys: readonly K[]): [K, ...K[]] | null {
  const first = keys.at(0);
  if (first === undefined) return null;
  return [first, ...keys.slice(1)];
}

interface DBCacheCore {
  touchKey(key: string): boolean;
  captureVersions(tags: readonly string[]): number[];
  areVersionsCurrent(
    tags: readonly string[],
    versions: readonly number[],
  ): boolean;
  registerEntry(
    key: string,
    tags: readonly string[],
    onEvict: () => void,
  ): void;
  deleteKey(key: string): void;
  registerInvalidationListener(listener: (tag: string | null) => void): void;
}

/**
 * Internal field-batching controller backed by a parent `DBCache`.
 * 상위 `DBCache`에 연결된 내부 필드 배치 컨트롤러.
 */
class DBCacheFieldController<T extends object> implements DBCacheFields<T> {
  private readonly cache: DBCacheCore;
  private readonly namespace: string;
  private readonly chunkSize: number;
  private readonly skipCache?: (key: string) => boolean;
  private readonly loadBatch: (
    id: string,
    keys: [keyof T, ...(keyof T)[]],
  ) => Promise<Partial<T>>;
  private readonly values = new Map<string, T[keyof T] | undefined>();
  private readonly inFlight = new Map<string, Promise<T[keyof T] | undefined>>();
  private readonly pending = new Map<string, PendingFieldBatch<T>>();
  private flushScheduled = false;

  constructor(cache: DBCacheCore, options: DBCacheFieldsOptions<T>) {
    this.cache = cache;
    this.namespace = options.namespace;
    this.chunkSize = options.chunkSize ?? Number.POSITIVE_INFINITY;
    this.skipCache = options.skipCache;
    this.loadBatch = options.load;
    this.cache.registerInvalidationListener((tag) => {
      this.detachInFlightForTag(tag);
    });
  }

  async read<K extends keyof T>(
    id: string,
    keys: readonly [K, ...K[]],
    base: () => T,
  ): Promise<Pick<T, K>> {
    const resolved = await this.fetchValues(id, keys);
    let full = base();
    for (const key of keys) {
      if (resolved.has(key)) {
        full = withProperty(full, String(key), resolved.get(key));
      }
    }
    return projectFields(full, keys);
  }

  async readPartial<K extends keyof T>(
    id: string,
    keys: readonly K[],
  ): Promise<Partial<Pick<T, K>>> {
    if (keys.length === 0) return {};
    const resolved = await this.fetchValues(id, keys);
    let out: Partial<Pick<T, K>> = {};
    for (const key of keys) {
      const value = resolved.get(key);
      if (value !== undefined) {
        out = withProperty(out, String(key), value);
      }
    }
    return out;
  }

  drop(id: string, patch: DBCacheFieldPatch<T>): void {
    for (const field of Object.keys(patch)) {
      const entryKey = buildFieldEntryKey(this.namespace, id, field);
      this.inFlight.delete(entryKey);
      this.cache.deleteKey(entryKey);
    }
  }

  write(id: string, patch: DBCacheFieldPatch<T>): void {
    for (const key in patch) {
      if (!Object.hasOwn(patch, key)) continue;
      const field = key;
      const entryKey = buildFieldEntryKey(this.namespace, id, field);
      this.inFlight.delete(entryKey);
      const value = patch[key];
      if (value === null || value === undefined) {
        this.cache.deleteKey(entryKey);
        continue;
      }
      if (this.skipCache?.(field)) continue;
      this.storeField(entryKey, buildFieldTags(this.namespace, id, field), value);
    }
  }

  private async fetchValues<K extends keyof T>(
    id: string,
    keys: readonly K[],
  ): Promise<Map<K, T[keyof T] | undefined>> {
    const split = this.partitionKeys(id, keys);
    const result = new Map<K, T[keyof T] | undefined>(split.cached);
    if (split.inFlight.length === 0 && split.missing.length === 0) {
      return result;
    }
    const inFlightPromise = Promise.all(
      split.inFlight.map(
        async ([key, promise]): Promise<[K, T[keyof T] | undefined]> => [
          key,
          await promise,
        ],
      ),
    );
    const missingPromise: Promise<Array<[K, T[keyof T] | undefined]>> =
      split.missing.length > 0
        ? this.enqueueMissing(id, split.missing).then((fetched) =>
            split.missing.map((key): [K, T[keyof T] | undefined] => [
              key,
              fetched[key],
            ]),
          )
        : Promise.resolve([]);
    const [inFlightValues, missingValues] = await Promise.all([
      inFlightPromise,
      missingPromise,
    ]);
    for (const [key, value] of inFlightValues) result.set(key, value);
    for (const [key, value] of missingValues) result.set(key, value);
    return result;
  }

  private partitionKeys<K extends keyof T>(
    id: string,
    keys: readonly K[],
  ): PartitionedFieldKeys<T, K> {
    const cached = new Map<K, T[keyof T] | undefined>();
    const inFlight: Array<[K, Promise<T[keyof T] | undefined>]> = [];
    const missing: K[] = [];
    const seen = new Set<K>();
    for (const key of keys) {
      if (seen.has(key)) continue;
      seen.add(key);
      const field = key;
      const entryKey = buildFieldEntryKey(this.namespace, id, field);
      if (!this.skipCache?.(field) && this.cache.touchKey(entryKey) && this.values.has(entryKey)) {
        cached.set(key, this.values.get(entryKey));
        continue;
      }
      const active = this.inFlight.get(entryKey);
      if (active) inFlight.push([key, active]);
      else missing.push(key);
    }
    return { cached, inFlight, missing };
  }

  private enqueueMissing(
    id: string,
    missing: readonly (keyof T)[],
  ): Promise<Partial<T>> {
    return new Promise<Partial<T>>((onLoaded, onError) => {
      let batch = this.pending.get(id);
      if (!batch) {
        batch = { id, fields: new Set<keyof T>(), waiters: [] };
        this.pending.set(id, batch);
      }
      for (const key of missing) batch.fields.add(key);
      batch.waiters.push({ onLoaded, onError });
      this.scheduleFlush();
    });
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      const batches = [...this.pending.values()];
      this.pending.clear();
      for (const batch of batches) {
        void this.executeBatch(batch);
      }
    });
  }

  private async executeBatch(batch: PendingFieldBatch<T>): Promise<void> {
    const keys = [...batch.fields];
    const combined: Partial<T> = {};
    const registered = new Map<string, Promise<T[keyof T] | undefined>>();
    try {
      for (let i = 0; i < keys.length; i += this.chunkSize) {
        const chunk = toNonEmptyTuple(keys.slice(i, i + this.chunkSize));
        if (chunk) {
          await this.fetchChunk(batch.id, chunk, combined, registered);
        }
      }
      for (const waiter of batch.waiters) waiter.onLoaded(combined);
    } catch (error) {
      const normalized = toBoundaryError(error);
      for (const waiter of batch.waiters) waiter.onError(normalized);
    } finally {
      for (const [entryKey, own] of registered) {
        if (this.inFlight.get(entryKey) === own) {
          this.inFlight.delete(entryKey);
        }
      }
    }
  }

  private async fetchChunk(
    id: string,
    chunk: [keyof T, ...(keyof T)[]],
    combined: Partial<T>,
    registered: Map<string, Promise<T[keyof T] | undefined>>,
  ): Promise<void> {
    const tagSnapshots = chunk.map((key) => {
      const tags = buildFieldTags(this.namespace, id, String(key));
      return { key, tags, versions: this.cache.captureVersions(tags) };
    });
    const chunkPromise = this.loadBatch(id, chunk);
    for (const key of chunk) {
      const entryKey = buildFieldEntryKey(this.namespace, id, String(key));
      const fieldPromise = chunkPromise.then((partial) => partial[key]);
      void fieldPromise.catch(() => {});
      this.inFlight.set(entryKey, fieldPromise);
      registered.set(entryKey, fieldPromise);
    }
    const fetched = await chunkPromise;
    for (const item of tagSnapshots) {
      const field = String(item.key);
      const entryKey = buildFieldEntryKey(this.namespace, id, field);
      const value = fetched[item.key];
      combined[item.key] = value;
      const own = registered.get(entryKey);
      const stillActive = own !== undefined && this.inFlight.get(entryKey) === own;
      if (
        stillActive &&
        !this.skipCache?.(field) &&
        this.cache.areVersionsCurrent(item.tags, item.versions)
      ) {
        this.storeField(entryKey, item.tags, value);
      }
    }
  }

  private storeField(
    entryKey: string,
    tags: readonly string[],
    value: T[keyof T] | undefined,
  ): void {
    this.cache.registerEntry(entryKey, tags, () => {
      this.values.delete(entryKey);
    });
    this.values.set(entryKey, value);
  }

  private detachInFlightForTag(tag: string | null): void {
    if (tag === null || tag === this.namespace) {
      this.inFlight.clear();
      return;
    }
    const fieldPrefix = `${this.namespace}:field:`;
    if (tag.startsWith(fieldPrefix)) {
      const suffix = `\u0000${tag.slice(fieldPrefix.length)}`;
      this.deleteInFlightWhere((key) => key.endsWith(suffix));
      return;
    }
    const recordPrefix = `${this.namespace}:`;
    if (tag.startsWith(recordPrefix)) {
      const prefix = `${this.namespace}\u0000${tag.slice(recordPrefix.length)}\u0000`;
      this.deleteInFlightWhere((key) => key.startsWith(prefix));
    }
  }

  private deleteInFlightWhere(predicate: (key: string) => boolean): void {
    for (const key of this.inFlight.keys()) {
      if (predicate(key)) this.inFlight.delete(key);
    }
  }
}

/**
 * Creates a typed value view backed by `cache`.
 * `cache`에 연결된 타입 지정 값 뷰를 생성함.
 */
function createDBCacheView<T>(cache: DBCacheCore): DBCacheView<T> {
  const values = new Map<string, { value: T }>();
  const inFlight = new InFlightGroup<string, T>();
  cache.registerInvalidationListener(() => {
    inFlight.clear();
  });
  return {
    get: (key: string, options: DBCacheLoadOptions<T>): Promise<T> => {
      const hit = cache.touchKey(key) ? values.get(key) : undefined;
      if (hit) return Promise.resolve(hit.value);
      const versions = cache.captureVersions(options.tags);
      return inFlight.run(key, async () => {
        const value = await options.load();
        const allowStore = options.shouldCache?.(value) ?? true;
        if (allowStore && cache.areVersionsCurrent(options.tags, versions)) {
          cache.registerEntry(key, options.tags, () => {
            values.delete(key);
          });
          values.set(key, { value });
        }
        return value;
      });
    },
  };
}

/**
 * Unified bounded database cache with tag-based invalidation, in-flight
 * request deduplication, typed views, and batched field access.
 * 태그 기반 무효화, 진행 중 요청 중복 제거, 타입 지정 뷰, 배치 필드 조회를
 * 제공하는 통합 상한 데이터베이스 캐시.
 *
 * @typeParam V - Value type for direct `.get()` usage. 직접 `.get()` 호출 시 사용할 값 타입.
 */
export class DBCache<V = object> {
  private readonly entries: BoundedCache<string, CacheSlot>;
  private readonly tagVersions = new Map<string, number>();
  private readonly tagKeys = new Map<string, Set<string>>();
  private readonly invalidationListeners: Array<(tag: string | null) => void> = [];
  private readonly defaultView: DBCacheView<V>;

  /**
   * Creates a bounded `DBCache` instance.
   * 상한이 있는 `DBCache` 인스턴스를 생성함.
   *
   * @param options - Cache bounds. 캐시 제한 설정.
   */
  constructor(options: DBCacheOptions) {
    this.entries = new BoundedCache<string, CacheSlot>({
      maxEntries: options.maxEntries,
      onEvict: (slot, key) => {
        this.removeIndex(key, slot.tags);
        slot.onEvict();
      },
    });
    this.defaultView = this.view<V>();
  }

  /**
   * Returns a cached value or loads it once while sharing concurrent requests.
   * 캐시 값을 반환하거나 동시 요청을 공유해 한 번만 불러옴.
   *
   * @param key - Cache key. 캐시 키.
   * @param options - Dependency tags and loader. 의존 태그와 로더.
   * @returns Cached or freshly loaded value. 캐시되었거나 새로 불러온 값.
   */
  get(key: string, options: DBCacheLoadOptions<V>): Promise<V> {
    return this.defaultView.get(key, options);
  }

  /**
   * Creates a typed value view backed by this `DBCache`'s shared LRU and tag
   * invalidation state.
   * 이 `DBCache`의 공유 LRU와 태그 무효화 상태를 사용하는 타입 지정 뷰를 생성함.
   *
   * @returns Typed cache view. 타입 지정 캐시 뷰.
   */
  view<T>(): DBCacheView<T> {
    return createDBCacheView<T>(this);
  }

  /**
   * Creates a typed batched field accessor backed by this `DBCache`.
   * 이 `DBCache`에 연결된 타입 지정 배치 필드 접근자를 생성함.
   *
   * @param options - Namespace, chunking, skip predicate, and batch loader. 네임스페이스, 청크 크기, 캐시 제외 조건, 배치 로더.
   * @returns Typed field accessor. 타입 지정 필드 접근자.
   */
  fields<T extends object>(options: DBCacheFieldsOptions<T>): DBCacheFields<T> {
    return new DBCacheFieldController<T>(this, options);
  }

  /**
   * Deletes one specific key from the cache.
   * 캐시에서 특정 키 하나를 제거함.
   *
   * @param key - Cache entry key. 캐시 항목 키.
   */
  deleteKey(key: string): void {
    this.entries.delete(key);
  }

  /**
   * Invalidates every entry that depends on `tag`.
   * `tag`에 의존하는 모든 항목을 무효화함.
   *
   * @param tag - Dependency tag. 의존 태그.
   */
  invalidateTag(tag: string): void {
    this.bumpVersion(tag);
    for (const listener of this.invalidationListeners) listener(tag);
    const keys = this.tagKeys.get(tag);
    if (!keys) return;
    const snapshot = [...keys];
    this.tagKeys.delete(tag);
    for (const key of snapshot) this.entries.delete(key);
  }

  /**
   * Invalidates every entry whose tag starts with `prefix`.
   * `prefix`로 시작하는 태그에 의존하는 모든 항목을 무효화함.
   *
   * @param prefix - Tag prefix. 태그 접두사.
   */
  invalidatePrefix(prefix: string): void {
    const tags = new Set<string>();
    for (const tag of this.tagVersions.keys()) {
      if (tag.startsWith(prefix)) tags.add(tag);
    }
    for (const tag of this.tagKeys.keys()) {
      if (tag.startsWith(prefix)) tags.add(tag);
    }
    for (const tag of tags) this.invalidateTag(tag);
  }

  /**
   * Clears all cached entries and invalidates pending loads.
   * 모든 캐시 항목을 비우고 진행 중인 로드를 무효화함.
   */
  clear(): void {
    for (const listener of this.invalidationListeners) listener(null);
    for (const tag of this.tagVersions.keys()) this.bumpVersion(tag);
    this.entries.clear();
    this.tagKeys.clear();
  }

  /** @internal */
  touchKey(key: string): boolean {
    return this.entries.get(key) !== undefined;
  }

  /** @internal */
  captureVersions(tags: readonly string[]): number[] {
    return tags.map((tag) => this.versionOf(tag));
  }

  /** @internal */
  areVersionsCurrent(
    tags: readonly string[],
    versions: readonly number[],
  ): boolean {
    for (let index = 0; index < tags.length; index += 1) {
      if ((this.tagVersions.get(tags[index]) ?? 0) !== versions[index]) {
        return false;
      }
    }
    return true;
  }

  /** @internal */
  registerEntry(
    key: string,
    tags: readonly string[],
    onEvict: () => void,
  ): void {
    this.entries.set(key, { tags, onEvict });
    for (const tag of tags) {
      this.versionOf(tag);
      let keys = this.tagKeys.get(tag);
      if (!keys) {
        keys = new Set<string>();
        this.tagKeys.set(tag, keys);
      }
      keys.add(key);
    }
  }

  /** @internal */
  registerInvalidationListener(listener: (tag: string | null) => void): void {
    this.invalidationListeners.push(listener);
  }

  private versionOf(tag: string): number {
    const version = this.tagVersions.get(tag) ?? 0;
    this.tagVersions.set(tag, version);
    return version;
  }

  private bumpVersion(tag: string): void {
    this.tagVersions.set(tag, (this.tagVersions.get(tag) ?? 0) + 1);
  }

  private removeIndex(key: string, tags: readonly string[]): void {
    for (const tag of tags) {
      const keys = this.tagKeys.get(tag);
      if (!keys) continue;
      keys.delete(key);
      if (keys.size === 0) this.tagKeys.delete(tag);
    }
  }
}
