import { SvelteMap, SvelteSet } from "svelte/reactivity";

/**
 * Lightweight reactive invalidation counters for direct {@link ISqlStorage} consumers.
 *
 * Stores zero domain data in memory: each domain only keeps a monotonically
 * increasing integer counter so mounted Svelte components can re-query only
 * the records they currently display when local writes or realtime sync events
 * mutate SQL storage.
 */

export type StorageDomain =
  | "authorNote"
  | "branch"
  | "character"
  | "chat"
  | "lorebook"
  | "message"
  | "module"
  | "persona"
  | "plugin"
  | "pluginCustomStorage"
  | "preset"
  | "prompt"
  | "script"
  | "setting";

const ALL_DOMAINS: readonly StorageDomain[] = [
  "authorNote",
  "branch",
  "character",
  "chat",
  "lorebook",
  "message",
  "module",
  "persona",
  "plugin",
  "pluginCustomStorage",
  "preset",
  "prompt",
  "script",
  "setting",
];

/**
 * Reactive per-domain revision counters. Read a property inside a Svelte
 * `$effect` or `$derived` to re-run when that domain changes in SQL storage.
 */
export const storageVersion = $state<Record<StorageDomain, number>>({
  authorNote: 0,
  branch: 0,
  character: 0,
  chat: 0,
  lorebook: 0,
  message: 0,
  module: 0,
  persona: 0,
  plugin: 0,
  pluginCustomStorage: 0,
  preset: 0,
  prompt: 0,
  script: 0,
  setting: 0,
});

/**
 * Reactive per-key revision counters for root settings. Read a property inside
 * a Svelte effect or derived to re-run only when that setting key changes.
 * 루트 설정의 키별 반응형 버전 카운터. Svelte effect나 derived 안에서
 * 프로퍼티를 읽으면 해당 설정 키가 변경될 때만 다시 실행됨.
 */
export const settingKeyVersions = $state<Record<string, number>>({});

/**
 * Reactive revision counter bumped when every root setting is invalidated,
 * such as after a full storage replace.
 * 전체 루트 설정이 무효화될 때 증가하는 반응형 버전 카운터.
 * 저장소 전체 교체 같은 경우에 사용함.
 */
export const settingResetVersion = $state({ value: 0 });

/**
 * Reads reactive version counters for the given root setting keys so the
 * enclosing Svelte `$effect` or `$derived` re-runs only when one of those keys
 * (or all settings) changes. Call synchronously before the first `await`.
 *
 * 지정한 루트 설정 키들의 반응형 버전 카운터를 읽어, 해당 키 중 하나(또는 전체
 * 설정)가 변경될 때만 감싸고 있는 Svelte `$effect`나 `$derived`가 다시 실행되게
 * 함. 첫 번째 `await` 이전에 동기적으로 호출해야 함.
 *
 * @param keys - Root setting keys to track. 추적할 루트 설정 키 목록.
 */
export function trackSettingKeys(keys: readonly string[]): void {
  void settingResetVersion.value;
  for (const key of keys) {
    void settingKeyVersions[key];
  }
}

export type StorageChangeListener = (
  changedKey?: string,
) => void | Promise<unknown>;

const domainListeners = new SvelteMap<StorageDomain, SvelteSet<StorageChangeListener>>();
let batchDepth = 0;
const pendingBatchedDomains = new SvelteSet<StorageDomain>();
const pendingBatchedSettingKeys = new SvelteSet<string>();

/**
 * Subscribes a callback to be invoked whenever a specific storage domain
 * changes in SQL storage.
 * 특정 SQL 저장소 도메인이 변경될 때 호출될 콜백을 구독함.
 *
 * @param domain - Storage domain to observe. 관찰할 저장소 도메인.
 * @param listener - Callback invoked on mutation or realtime invalidation. 변경 또는 실시간 무효화 시 실행되는 콜백.
 * @returns Unsubscribe function. 구독 해제 함수.
 */
export function onStorageChanged(
  domain: StorageDomain,
  listener: StorageChangeListener,
): () => void {
  let set = domainListeners.get(domain);
  if (!set) {
    set = new SvelteSet();
    domainListeners.set(domain, set);
  }
  const listenerSet = set;
  listenerSet.add(listener);
  return () => {
    listenerSet.delete(listener);
  };
}

/**
 * Invokes registered domain listeners synchronously so read caches invalidate
 * before any reactive counter update or subsequent read inside a batch.
 * 배치 내부의 후속 읽기나 반응형 카운터 갱신 전에 읽기 캐시가 무효화되도록
 * 등록된 도메인 리스너를 동기적으로 호출한다.
 *
 * @param domain - Storage domain whose state changed. 상태가 변경된 저장소 도메인.
 * @param changedKey - Optional changed setting key. 선택적 변경 설정 키.
 */
function notifyDomainListenersSync(
  domain: StorageDomain,
  changedKey?: string,
): void {
  const listeners = domainListeners.get(domain);
  if (!listeners) return;
  for (const listener of [...listeners]) {
    void listener(changedKey);
  }
}

/**
 * Invokes registered domain listeners sequentially to keep memory bounded on
 * low-RAM Android devices during realtime sync.
 * 실시간 동기화 중 저메모리 Android 기기의 메모리 사용을 억제하도록
 * 등록된 도메인 리스너를 순차적으로 호출한다.
 *
 * @param domain - Storage domain whose state changed. 상태가 변경된 저장소 도메인.
 * @param changedKey - Optional changed setting key. 선택적 변경 설정 키.
 */
async function notifyDomainListenersAsync(
  domain: StorageDomain,
  changedKey?: string,
): Promise<void> {
  const listeners = domainListeners.get(domain);
  if (!listeners) return;
  for (const listener of [...listeners]) {
    await listener(changedKey);
  }
}

/**
 * Bumps reactive version counters for a storage domain.
 * 저장소 도메인의 반응형 버전 카운터를 증가시킨다.
 *
 * @param domain - Storage domain to bump. 증가시킬 저장소 도메인.
 */
function bumpDomainVersion(domain: StorageDomain): void {
  storageVersion[domain] += 1;
  if (domain === "setting") settingResetVersion.value += 1;
}

/**
 * Bumps reactive version counters for a single root setting key.
 * 단일 루트 설정 키의 반응형 버전 카운터를 증가시킨다.
 *
 * @param key - Root setting key to bump. 증가시킬 루트 설정 키.
 */
function bumpSettingKeyVersion(key: string): void {
  storageVersion.setting += 1;
  settingKeyVersions[key] = (settingKeyVersions[key] ?? 0) + 1;
}

/**
 * Increments reactive counters for specific root setting keys and notifies
 * setting-domain listeners immediately so caches never serve stale values.
 * 특정 루트 설정 키의 반응형 카운터를 증가시키고, 캐시가 오래된 값을
 * 반환하지 않도록 setting 도메인 리스너를 즉시 호출한다.
 *
 * @param keys - Setting keys whose persisted values changed. 영속 값이 변경된 설정 키 목록.
 */
export function notifySettingChanged(...keys: string[]): void {
  const unique = [...new SvelteSet(keys)];
  if (unique.length === 0) return;
  for (const key of unique) {
    notifyDomainListenersSync("setting", key);
  }
  if (batchDepth > 0) {
    for (const key of unique) {
      pendingBatchedSettingKeys.add(key);
    }
    return;
  }
  for (const key of unique) {
    bumpSettingKeyVersion(key);
  }
}

/**
 * Flushes coalesced reactive version bumps when the outermost notification
 * batch exits. Cache invalidation listeners already ran on each write.
 * 최외곽 알림 배치가 종료될 때 병합된 반응형 버전 증가를 일괄 반영한다.
 * 캐시 무효화 리스너는 각 쓰기 시점에 이미 즉시 실행되었다.
 */
function flushBatchedNotifications(): void {
  const domains = [...pendingBatchedDomains];
  const changedSettingKeys = [...pendingBatchedSettingKeys];
  pendingBatchedDomains.clear();
  pendingBatchedSettingKeys.clear();
  const resetAllSettings = domains.includes("setting");
  for (const domain of domains) {
    bumpDomainVersion(domain);
  }
  if (resetAllSettings) return;
  for (const key of changedSettingKeys) {
    bumpSettingKeyVersion(key);
  }
}

/**
 * Runs an async operation inside a re-entrant notification batch.
 * Reactive version bumps emitted during the batch are coalesced and flushed
 * once per domain when the outermost batch exits, while cache-invalidation
 * listeners still run immediately on each write.
 *
 * 재진입 가능한 알림 배치 범위 안에서 비동기 작업을 실행한다. 배치 도중
 * 발생한 반응형 버전 증가는 최외곽 배치가 종료될 때 도메인당 1회로 병합되며,
 * 캐시 무효화 리스너는 각 쓰기마다 즉시 실행된다.
 *
 * @param fn - Async operation performing one or more storage writes. 하나 이상의 저장소 쓰기를 수행하는 비동기 작업.
 * @returns Resolved value of `fn`. `fn`의 반환값.
 */
export async function batchStorageNotifications<T>(
  fn: () => Promise<T>,
): Promise<T> {
  batchDepth += 1;
  try {
    return await fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) flushBatchedNotifications();
  }
}

/**
 * Notifies cache-invalidation listeners with one or more changed field keys
 * and increments (or batches) the reactive version counter for one storage domain.
 * 하나의 저장소 도메인에 대해 변경된 하나 이상의 필드 키와 함께 캐시 무효화
 * 리스너를 즉시 호출하고 반응형 버전 카운터를 증가(또는 배치 병합)시킨다.
 *
 * @param domain - Storage domain whose persisted SQL state changed. 영속 SQL 상태가 변경된 저장소 도메인.
 * @param changedKeys - Field keys that changed within the domain. 도메인 내에서 변경된 필드 키 목록.
 */
export function notifyDomainKeysChanged(
  domain: StorageDomain,
  ...changedKeys: string[]
): void {
  const unique = [...new SvelteSet(changedKeys)];
  if (unique.length === 0) {
    notifyStorageChanged(domain);
    return;
  }
  for (const key of unique) {
    notifyDomainListenersSync(domain, key);
  }
  if (batchDepth > 0) {
    pendingBatchedDomains.add(domain);
    return;
  }
  bumpDomainVersion(domain);
}

/**
 * Notifies cache-invalidation listeners immediately and increments (or batches)
 * reactive version counters for one or more storage domains.
 * 하나 이상의 저장소 도메인에 대해 캐시 무효화 리스너를 즉시 호출하고
 * 반응형 버전 카운터를 증가(또는 배치 병합)시킨다.
 *
 * @param domains - Domains whose persisted SQL state has changed. 영속 SQL 상태가 변경된 도메인 목록.
 */
export function notifyStorageChanged(...domains: StorageDomain[]): void {
  for (const domain of domains) {
    notifyDomainListenersSync(domain);
  }
  if (batchDepth > 0) {
    for (const domain of domains) {
      pendingBatchedDomains.add(domain);
    }
    return;
  }
  for (const domain of domains) {
    bumpDomainVersion(domain);
  }
}

/**
 * Awaits each registered listener sequentially (keeping memory bounded on
 * low-RAM Android devices during realtime sync), then increments (or batches)
 * the reactive version counter for one or more storage domains.
 *
 * 등록된 구독자를 순차적으로 `await`한 뒤(실시간 동기화 중 저메모리 Android
 * 기기의 메모리 피크 억제) 하나 이상의 저장소 도메인 버전을 증가(또는 배치 병합)시킨다.
 *
 * @param domains - Domains whose persisted SQL state has changed. 영속 SQL 상태가 변경된 도메인 목록.
 */
export async function notifyStorageChangedAsync(
  ...domains: StorageDomain[]
): Promise<void> {
  for (const domain of domains) {
    await notifyDomainListenersAsync(domain);
  }
  if (batchDepth > 0) {
    for (const domain of domains) {
      pendingBatchedDomains.add(domain);
    }
    return;
  }
  for (const domain of domains) {
    bumpDomainVersion(domain);
  }
}

/**
 * Increments the reactive version counter for every storage domain (for example
 * after a full database replace or snapshot restore).
 */
export function notifyAllStorageChanged(): void {
  notifyStorageChanged(...ALL_DOMAINS);
}
