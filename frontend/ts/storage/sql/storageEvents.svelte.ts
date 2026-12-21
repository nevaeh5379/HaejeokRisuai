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
 * 루트 설정의 키별 반응형 버전 카운터입니다. Svelte effect나 derived 안에서
 * 프로퍼티를 읽으면 해당 설정 키가 변경될 때만 다시 실행됩니다.
 */
export const settingKeyVersions = $state<Record<string, number>>({});

/**
 * Reactive revision counter bumped when every root setting is invalidated,
 * such as after a full storage replace.
 * 전체 루트 설정이 무효화될 때 증가하는 반응형 버전 카운터입니다.
 * 저장소 전체 교체 같은 경우에 사용합니다.
 */
export const settingResetVersion = $state({ value: 0 });

/**
 * Reads reactive version counters for the given root setting keys so the
 * enclosing Svelte `$effect` or `$derived` re-runs only when one of those keys
 * (or all settings) changes. Call synchronously before the first `await`.
 *
 * 지정한 루트 설정 키들의 반응형 버전 카운터를 읽어, 해당 키 중 하나(또는 전체
 * 설정)가 변경될 때만 감싸고 있는 Svelte `$effect`나 `$derived`가 다시 실행되게
 * 합니다. 첫 번째 `await` 이전에 동기적으로 호출해야 합니다.
 *
 * @param keys - Root setting keys to track. 추적할 루트 설정 키 목록입니다.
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
 * 특정 SQL 저장소 도메인이 변경될 때 호출될 콜백을 구독합니다.
 *
 * @param domain - Storage domain to observe. 관찰할 저장소 도메인입니다.
 * @param listener - Callback invoked on mutation or realtime invalidation. 변경 또는 실시간 무효화 시 실행되는 콜백입니다.
 * @returns Unsubscribe function. 구독 해제 함수입니다.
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

function dispatchDomainSync(domain: StorageDomain): void {
  storageVersion[domain] += 1;
  if (domain === "setting") settingResetVersion.value += 1;
  const listeners = domainListeners.get(domain);
  if (listeners) {
    for (const listener of listeners) {
      void listener();
    }
  }
}

async function dispatchDomainAsync(domain: StorageDomain): Promise<void> {
  storageVersion[domain] += 1;
  if (domain === "setting") settingResetVersion.value += 1;
  const listeners = domainListeners.get(domain);
  if (listeners) {
    for (const listener of listeners) {
      await listener();
    }
  }
}

function dispatchSettingKeySync(key: string): void {
  storageVersion.setting += 1;
  settingKeyVersions[key] = (settingKeyVersions[key] ?? 0) + 1;
  const listeners = domainListeners.get("setting");
  if (listeners) {
    for (const listener of listeners) {
      void listener(key);
    }
  }
}

async function dispatchSettingKeyAsync(key: string): Promise<void> {
  storageVersion.setting += 1;
  settingKeyVersions[key] = (settingKeyVersions[key] ?? 0) + 1;
  const listeners = domainListeners.get("setting");
  if (listeners) {
    for (const listener of listeners) {
      await listener(key);
    }
  }
}

/**
 * Increments reactive counters for specific root setting keys and notifies
 * setting-domain listeners.
 * 특정 루트 설정 키의 반응형 카운터를 증가시키고 setting 도메인 구독자에게
 * 알립니다.
 *
 * @param keys - Setting keys whose persisted values changed. 영속 값이 변경된 설정 키 목록입니다.
 */
export function notifySettingChanged(...keys: string[]): void {
  const unique = [...new SvelteSet(keys)];
  if (unique.length === 0) return;
  if (batchDepth > 0) {
    for (const key of unique) {
      pendingBatchedSettingKeys.add(key);
    }
    return;
  }
  for (const key of unique) {
    dispatchSettingKeySync(key);
  }
}

/**
 * Runs an async operation inside a re-entrant notification batch.
 * Domain change signals emitted during the batch are coalesced and dispatched
 * once per domain when the outermost batch exits.
 *
 * 재진입 가능한 알림 배치 범위 안에서 비동기 작업을 실행합니다. 배치 도중
 * 발생한 도메인 변경 시그널은 하나로 병합되어 최외곽 배치가 종료될 때
 * 도메인당 1회만 발사됩니다.
 *
 * @param fn - Async operation performing one or more storage writes. 하나 이상의 저장소 쓰기를 수행하는 비동기 작업입니다.
 * @returns Resolved value of `fn`. `fn`의 반환값입니다.
 */
async function flushBatchedNotifications(): Promise<void> {
  const domains = [...pendingBatchedDomains];
  const changedSettingKeys = [...pendingBatchedSettingKeys];
  pendingBatchedDomains.clear();
  pendingBatchedSettingKeys.clear();
  const resetAllSettings = domains.includes("setting");
  for (const domain of domains) {
    await dispatchDomainAsync(domain);
  }
  if (resetAllSettings) return;
  for (const key of changedSettingKeys) {
    await dispatchSettingKeyAsync(key);
  }
}

export async function batchStorageNotifications<T>(
  fn: () => Promise<T>,
): Promise<T> {
  batchDepth += 1;
  try {
    return await fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) await flushBatchedNotifications();
  }
}

/**
 * Increments the reactive version counter for one or more storage domains.
 * 하나 이상의 저장소 도메인에 대한 반응형 버전 카운터를 증가시키고 구독자에게 알립니다.
 *
 * @param domains - Domains whose persisted SQL state has changed. 영속 SQL 상태가 변경된 도메인 목록입니다.
 */
export function notifyStorageChanged(...domains: StorageDomain[]): void {
  if (batchDepth > 0) {
    for (const domain of domains) {
      pendingBatchedDomains.add(domain);
    }
    return;
  }
  for (const domain of domains) {
    dispatchDomainSync(domain);
  }
}

/**
 * Increments the reactive version counter for one or more storage domains and
 * awaits each registered listener sequentially (keeping memory bounded on
 * low-RAM Android devices during realtime sync).
 *
 * 하나 이상의 저장소 도메인 버전을 증가시키고 등록된 구독자를 순차적으로
 * `await`합니다(실시간 동기화 중 저메모리 Android 기기의 메모리 피크를 억제합니다).
 *
 * @param domains - Domains whose persisted SQL state has changed. 영속 SQL 상태가 변경된 도메인 목록입니다.
 */
export async function notifyStorageChangedAsync(
  ...domains: StorageDomain[]
): Promise<void> {
  if (batchDepth > 0) {
    for (const domain of domains) {
      pendingBatchedDomains.add(domain);
    }
    return;
  }
  for (const domain of domains) {
    await dispatchDomainAsync(domain);
  }
}

/**
 * Increments the reactive version counter for every storage domain (for example
 * after a full database replace or snapshot restore).
 */
export function notifyAllStorageChanged(): void {
  notifyStorageChanged(...ALL_DOMAINS);
}
