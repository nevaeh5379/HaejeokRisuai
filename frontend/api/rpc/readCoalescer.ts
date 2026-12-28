import {
  COALESCE_DOMAINS,
  COALESCE_MAX_ENTRIES,
  COALESCE_TTL_MS,
  MESSAGE_COALESCE_MAX_ENTRIES,
  MESSAGE_COALESCE_TTL_MS,
} from "./wireProtocol.ts";

/** One cached read result with its root domain and expiry timestamp. */
interface CoalescedEntry {
  domainRoot: string;
  expiresAt: number;
  value: unknown;
}

/**
 * Short-lived read coalescing cache for `RpcSqlStorage`: deduplicates
 * in-flight reads per cache key and keeps bounded, TTL-expiring snapshots of
 * recent reads for coalescable domains (messages use a shorter TTL).
 * `RpcSqlStorage`용 단기 읽기 병합 캐시: 캐시 키별로 진행 중 읽기를
 * 중복 제거하고, 병합 대상 도메인의 최근 읽기 스냅샷을 상한과 TTL로 유지함
 * (메시지는 더 짧은 TTL을 사용).
 */
export class ReadCoalescer {
  private readonly inFlightReads = new Map<string, Promise<unknown>>();
  private readonly recentReads = new Map<string, CoalescedEntry>();
  private readonly recentMessageReads = new Map<string, CoalescedEntry>();
  private uncachedDomains: ReadonlySet<string> = new Set();

  /**
   * Configures domains whose read responses are cached by an outer layer so
   * this coalescer skips storing duplicate entries while keeping in-flight
   * deduplication active.
   * 상위 계층이 읽기 응답을 캐시하는 도메인을 지정해, 진행 중 중복 제거는
   * 유지하면서 이 코얼레서가 중복 캐시 항목을 저장하지 않도록 설정함.
   *
   * @param domains - Root domain names owned by an outer cache. 상위 캐시가 담당하는 루트 도메인 이름 집합.
   */
  setUncachedDomains(domains: ReadonlySet<string>): void {
    this.uncachedDomains = new Set(domains);
    for (const domain of this.uncachedDomains) {
      this.evictDomain(domain);
    }
    if (this.uncachedDomains.has("message")) {
      this.recentMessageReads.clear();
    }
  }

  /**
   * Returns the total number of entries currently stored in the coalescer's
   * recent-read caches.
   * 코얼레서의 최근 읽기 캐시에 현재 저장된 총 항목 수를 반환함.
   *
   * @returns Count of cached read entries. 캐시된 읽기 항목 수.
   */
  getCachedEntryCount(): number {
    return this.recentReads.size + this.recentMessageReads.size;
  }

  /**
   * Returns the fresh coalesced entry for a read, evicting it when expired.
   * 읽기의 최신 병합 항목을 반환하며, 만료된 경우 해당 항목을 제거함.
   *
   * @param domain - Target storage domain. 대상 저장소 도메인.
   * @param cacheKey - Coalescing cache key. 병합 캐시 키.
   * @returns Fresh entry, or undefined. 최신 항목 또는 undefined.
   */
  takeFresh(domain: string, cacheKey: string): CoalescedEntry | undefined {
    const domainRoot = domain.split(".")[0];
    if (this.uncachedDomains.has(domainRoot)) return undefined;
    const now = Date.now();
    if (domain === "message") {
      return this.takeFreshFrom(this.recentMessageReads, cacheKey, now);
    }
    if (COALESCE_DOMAINS.has(domain)) {
      return this.takeFreshFrom(this.recentReads, cacheKey, now);
    }
    return undefined;
  }

  /**
   * Stores a read result in the coalescing cache of its domain, evicting the
   * oldest entry when the bounded cache is full.
   * 도메인의 병합 캐시에 읽기 결과를 저장하며, 상한이 있는 캐시가 가득 차면
   * 가장 오래된 항목을 제거함.
   *
   * @param domain - Target storage domain. 대상 저장소 도메인.
   * @param cacheKey - Coalescing cache key. 병합 캐시 키.
   * @param value - Read result. 읽기 결과.
   */
  remember(domain: string, cacheKey: string, value: unknown): void {
    const domainRoot = domain.split(".")[0];
    if (this.uncachedDomains.has(domainRoot)) return;
    const now = Date.now();
    if (domain === "message") {
      this.store(
        this.recentMessageReads,
        cacheKey,
        { domainRoot, expiresAt: now + MESSAGE_COALESCE_TTL_MS, value },
        MESSAGE_COALESCE_MAX_ENTRIES,
      );
    } else if (COALESCE_DOMAINS.has(domain)) {
      this.store(
        this.recentReads,
        cacheKey,
        { domainRoot, expiresAt: now + COALESCE_TTL_MS, value },
        COALESCE_MAX_ENTRIES,
      );
    }
  }

  /**
   * Returns the in-flight read promise for a cache key, if any.
   * 캐시 키에 대한 진행 중 읽기 프로미스가 있으면 반환함.
   */
  getInFlight(cacheKey: string): Promise<unknown> | undefined {
    return this.inFlightReads.get(cacheKey);
  }

  /**
   * Registers the in-flight read promise for a cache key.
   * 캐시 키에 대한 진행 중 읽기 프로미스를 등록함.
   */
  setInFlight(cacheKey: string, task: Promise<unknown>): void {
    this.inFlightReads.set(cacheKey, task);
  }

  /**
   * Removes the in-flight entry only when it still matches the given task,
   * so a newer read is never dropped by a stale cleanup.
   * 주어진 작업과 여전히 일치할 때만 진행 중 항목을 제거하여, 최신 읽기가
   * 오래된 정리로 삭제되지 않도록 함.
   */
  deleteInFlight(cacheKey: string, task: Promise<unknown>): void {
    if (this.inFlightReads.get(cacheKey) === task) {
      this.inFlightReads.delete(cacheKey);
    }
  }

  /**
   * Evicts coalesced reads and in-flight reads belonging to one root domain
   * without touching other domains.
   * 하나의 루트 도메인에 속한 병합 읽기와 진행 중 읽기를 다른 도메인은
   * 건드리지 않고 제거함.
   *
   * @param root - Root domain name. 루트 도메인 이름.
   */
  evictDomain(root: string): void {
    for (const [key, entry] of this.recentReads) {
      if (entry.domainRoot === root) {
        this.recentReads.delete(key);
      }
    }
    for (const key of this.inFlightReads.keys()) {
      if (key.startsWith(`${root}.`) || key.startsWith(`${root}:`)) {
        this.inFlightReads.delete(key);
      }
    }
  }

  /**
   * Clears all coalesced message reads (message and branch domains).
   * 병합된 메시지 읽기ทั้งหมด를 비웁니다(message·branch 도메인).
   */
  evictMessageReads(): void {
    this.recentMessageReads.clear();
  }

  /**
   * Clears every coalescing and in-flight entry.
   * 모든 병합 항목과 진행 중 항목을 비웁니다.
   */
  invalidateAll(): void {
    this.inFlightReads.clear();
    this.recentReads.clear();
    this.recentMessageReads.clear();
  }

  /**
   * Returns a fresh entry from one cache, deleting it when expired.
   * 하나의 캐시에서 최신 항목을 반환하며, 만료된 경우 해당 항목을 삭제함.
   */
  private takeFreshFrom(
    cache: Map<string, CoalescedEntry>,
    cacheKey: string,
    now: number,
  ): CoalescedEntry | undefined {
    const cached = cache.get(cacheKey);
    if (!cached) return undefined;
    if (cached.expiresAt > now) return cached;
    cache.delete(cacheKey);
    return undefined;
  }

  /**
   * Stores one entry, evicting the oldest key at capacity.
   * 항목 하나를 저장하며 용량 초과 시 가장 오래된 키를 제거함.
   */
  private store(
    cache: Map<string, CoalescedEntry>,
    cacheKey: string,
    entry: CoalescedEntry,
    maxEntries: number,
  ): void {
    if (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(cacheKey, entry);
  }
}
