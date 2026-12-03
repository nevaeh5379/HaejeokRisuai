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

const domainListeners = new Map<StorageDomain, Set<() => void>>();

/**
 * Subscribes a callback to be invoked whenever a specific storage domain
 * changes in SQL storage.
 *
 * @param domain - Storage domain to observe.
 * @param listener - Callback invoked on mutation or realtime invalidation.
 * @returns Unsubscribe function.
 */
export function onStorageChanged(
  domain: StorageDomain,
  listener: () => void,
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

/**
 * Increments the reactive version counter for one or more storage domains.
 *
 * @param domains - Domains whose persisted SQL state has changed.
 */
export function notifyStorageChanged(...domains: StorageDomain[]): void {
  for (const domain of domains) {
    storageVersion[domain] += 1;
    const listeners = domainListeners.get(domain);
    if (listeners) {
      for (const listener of listeners) {
        listener();
      }
    }
  }
}

/**
 * Increments the reactive version counter for every storage domain (for example
 * after a full database replace or snapshot restore).
 */
export function notifyAllStorageChanged(): void {
  notifyStorageChanged(...ALL_DOMAINS);
}
