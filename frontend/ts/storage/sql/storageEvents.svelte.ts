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

export type StorageChangeListener = () => void | Promise<unknown>;

const domainListeners = new Map<StorageDomain, Set<StorageChangeListener>>();
let batchDepth = 0;
const pendingBatchedDomains = new Set<StorageDomain>();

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
    set = new Set();
    domainListeners.set(domain, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

function dispatchDomainSync(domain: StorageDomain): void {
  storageVersion[domain] += 1;
  const listeners = domainListeners.get(domain);
  if (listeners) {
    for (const listener of listeners) {
      void listener();
    }
  }
}

async function dispatchDomainAsync(domain: StorageDomain): Promise<void> {
  storageVersion[domain] += 1;
  const listeners = domainListeners.get(domain);
  if (listeners) {
    for (const listener of listeners) {
      await listener();
    }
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
export async function batchStorageNotifications<T>(
  fn: () => Promise<T>,
): Promise<T> {
  batchDepth += 1;
  try {
    return await fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0 && pendingBatchedDomains.size > 0) {
      const domains = [...pendingBatchedDomains];
      pendingBatchedDomains.clear();
      for (const domain of domains) {
        await dispatchDomainAsync(domain);
      }
    }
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
