import { BoundedCache } from "../../memory/boundedCache";
import { InFlightGroup } from "./inFlight";

interface CacheEntry<V> {
  value: V;
  tags: readonly string[];
}

export interface SqlReadCacheOptions {
  /** Maximum number of retained entries. 보관할 최대 항목 수. */
  maxEntries: number;
}

export interface SqlReadLoadOptions<V> {
  /** Dependency tags invalidated by storage events. 저장소 이벤트로 무효화할 의존 태그. */
  tags: readonly string[];
  /** Loads the value on a cache miss. 캐시 미스 시 값을 불러옴. */
  load: () => Promise<V>;
  /** Optional predicate skipping cache storage for oversized values. 대용량 값의 캐시 저장을 건너뛰는 선택적 조건. */
  shouldCache?: (value: V) => boolean;
}

/**
 * Shared read-through cache with tag invalidation and in-flight deduplication.
 * 태그 무효화와 진행 중 요청 병합을 제공하는 공유 읽기 캐시.
 *
 * @typeParam K - Cache key type. 캐시 키 타입.
 * @typeParam V - Cached value type. 캐시 값 타입.
 */
export class SqlReadCache<K, V> {
  private readonly entries: BoundedCache<K, CacheEntry<V>>;
  private readonly inFlight = new InFlightGroup<K, V>();
  private readonly tagVersions = new Map<string, number>();
  private readonly tagKeys = new Map<string, Set<K>>();

  /**
   * Creates a bounded shared read cache.
   * 제한된 공유 읽기 캐시를 생성함.
   *
   * @param options - Cache bounds. 캐시 제한 설정.
   */
  constructor(options: SqlReadCacheOptions) {
    this.entries = new BoundedCache<K, CacheEntry<V>>({
      maxEntries: options.maxEntries,
      onEvict: (entry, key) => this.removeIndex(key, entry.tags),
    });
  }

  /**
   * Returns a cached value or loads it once while sharing concurrent requests.
   * 캐시 값을 반환하거나 동시 요청을 공유해 한 번만 불러옴.
   *
   * @param key - Cache key. 캐시 키.
   * @param options - Dependency tags and loader. 의존 태그와 로더.
   * @returns Cached or freshly loaded value. 캐시되었거나 새로 불러온 값.
   */
  async get(key: K, options: SqlReadLoadOptions<V>): Promise<V> {
    const cached = this.entries.get(key);
    if (cached) return cached.value;

    const versions = options.tags.map((tag) => this.versionOf(tag));
    return this.inFlight.run(key, async () => {
      const value = await options.load();
      if (
        this.isCurrent(options.tags, versions) &&
        (options.shouldCache?.(value) ?? true)
      ) {
        this.store(key, { value, tags: options.tags });
      }
      return value;
    });
  }

  /**
   * Invalidates every entry that depends on a tag.
   * 태그에 의존하는 모든 항목을 무효화함.
   *
   * @param tag - Dependency tag. 의존 태그.
   */
  invalidateTag(tag: string): void {
    this.bumpVersion(tag);
    this.inFlight.clear();
    const keys = this.tagKeys.get(tag);
    if (!keys) return;
    const snapshot = [...keys];
    this.tagKeys.delete(tag);
    for (const key of snapshot) this.entries.delete(key);
  }

  /**
   * Invalidates every entry whose tag starts with the supplied prefix.
   * 지정한 접두사로 시작하는 태그에 의존하는 모든 항목을 무효화함.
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
   * Clears all cached values and invalidates pending loads.
   * 모든 캐시 값을 지우고 진행 중인 로드를 무효화함.
   */
  clear(): void {
    this.inFlight.clear();
    for (const tag of this.tagVersions.keys()) this.bumpVersion(tag);
    this.entries.clear();
    this.tagKeys.clear();
  }

  private versionOf(tag: string): number {
    const version = this.tagVersions.get(tag) ?? 0;
    this.tagVersions.set(tag, version);
    return version;
  }

  private bumpVersion(tag: string): void {
    this.tagVersions.set(tag, (this.tagVersions.get(tag) ?? 0) + 1);
  }

  private isCurrent(tags: readonly string[], versions: readonly number[]): boolean {
    for (let index = 0; index < tags.length; index += 1) {
      if ((this.tagVersions.get(tags[index]) ?? 0) !== versions[index]) {
        return false;
      }
    }
    return true;
  }

  private store(key: K, entry: CacheEntry<V>): void {
    this.removeIndex(key, this.entries.get(key)?.tags ?? []);
    this.entries.set(key, entry);
    for (const tag of entry.tags) {
      this.versionOf(tag);
      let keys = this.tagKeys.get(tag);
      if (!keys) {
        keys = new Set<K>();
        this.tagKeys.set(tag, keys);
      }
      keys.add(key);
    }
  }

  private removeIndex(key: K, tags: readonly string[]): void {
    for (const tag of tags) {
      const keys = this.tagKeys.get(tag);
      if (!keys) continue;
      keys.delete(key);
      if (keys.size === 0) this.tagKeys.delete(tag);
    }
  }
}
