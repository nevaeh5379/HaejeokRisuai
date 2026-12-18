import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { beginSave } from "./saveActivity.svelte";
import {
  notifyAllStorageChanged,
  notifySettingChanged,
  notifyStorageChanged,
  type StorageDomain,
} from "./storageEvents.svelte";
import { isCapacitor, isTauri, isNodeServer } from "../../platform";
import { getLogger } from "@logtape/logtape";

let storageSingleton: ISqlStorage | null = null;
let storageCreationPromise: Promise<ISqlStorage> | null = null;


const logger = getLogger(["haejeok", "storage"]);
export type SqlBranchStorage = ISqlStorage & {
  branch: ISqlStorage["branch"] &
  Required<
    Pick<
      ISqlStorage["branch"],
      "list" | "graph" | "messages" | "create" | "activate"
    >
  >;
};

const REQUIRED_BRANCH_STORAGE_METHODS = [
  "list",
  "graph",
  "messages",
  "create",
  "activate",
] as const;

const DOMAIN_MUTATION_METHODS: Partial<
  Record<StorageDomain, ReadonlySet<string>>
> = {
  authorNote: new Set(["create", "update", "delete"]),
  branch: new Set(["create", "activate"]),
  character: new Set(["create", "update"]),
  chat: new Set(["create", "update", "delete", "move"]),
  lorebook: new Set(["create", "update", "delete", "move"]),
  message: new Set(["save", "delete"]),
  module: new Set(["create", "update", "delete", "move"]),
  persona: new Set(["create", "update", "delete", "move"]),
  plugin: new Set(["upsert", "upsertMany", "delete", "deleteMany", "setEnabled", "reorder"]),
  pluginCustomStorage: new Set(["set", "delete", "clear"]),
  preset: new Set(["create", "update", "delete", "move"]),
  prompt: new Set(["update"]),
  script: new Set(["create", "update", "delete", "move"]),
  setting: new Set(["set", "delete"]),
};

const NESTED_MUTATION_SUBDOMAINS: Partial<
  Record<StorageDomain, Readonly<Record<string, ReadonlySet<string>>>>
> = {
  authorNote: { scriptWrite: new Set(["set"]) },
  chat: { folder: new Set(["create", "update", "delete", "move"]) },
  persona: { active: new Set(["set"]) },
  plugin: { script: new Set(["upsert", "upsertMany"]) },
  preset: { active: new Set(["set"]) },
};

function wrapDomainProxy<T extends object>(
  domain: StorageDomain,
  target: T,
): T {
  const mutators = DOMAIN_MUTATION_METHODS[domain];
  const nestedMap = NESTED_MUTATION_SUBDOMAINS[domain];
  const nestedCache = new Map<string, object>();

  return new Proxy(target, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver);
      if (typeof prop === "string" && nestedMap?.[prop] && value && typeof value === "object") {
        let wrapped = nestedCache.get(prop);
        if (!wrapped) {
          const nestedMutators = nestedMap[prop];
          wrapped = new Proxy(value as object, {
            get(subObj, subProp, subReceiver) {
              const subVal = Reflect.get(subObj, subProp, subReceiver);
              if (
                typeof subProp === "string" &&
                nestedMutators.has(subProp) &&
                typeof subVal === "function"
              ) {
                return async (...args: unknown[]) => {
                  const finish = beginSave();
                  try {
                    const result = await subVal.apply(subObj, args);
                    logger.debug("SQL mutation: {domain}.{method}", {
                      domain,
                      method: `${prop}.${subProp}`,
                    });
                    notifyStorageChanged(domain);
                    return result;
                  } finally {
                    finish();
                  }
                };
              }
              return subVal;
            },
          });
          nestedCache.set(prop, wrapped);
        }
        return wrapped;
      }

      if (
        typeof prop === "string" &&
        mutators?.has(prop) &&
        typeof value === "function"
      ) {
        return async (...args: unknown[]) => {
          const finish = beginSave();
          try {
            const result = await value.apply(obj, args);
            logger.debug("SQL mutation: {domain}.{method}", {
              domain,
              method: prop,
            });
            if (
              domain === "setting" &&
              (prop === "set" || prop === "delete") &&
              typeof args[0] === "string"
            ) {
              notifySettingChanged(args[0]);
            } else {
              notifyStorageChanged(domain);
            }
            return result;
          } finally {
            finish();
          }
        };
      }
      return value;
    },
  });
}

/**
 * Wraps an {@link ISqlStorage} instance so domain mutations drive the save
 * activity indicator and bump lightweight reactive invalidation counters in
 * {@link storageEvents.svelte.ts}.
 *
 * @param inner - Underlying SQL storage driver/RPC client.
 */
function wrapWithStorageEvents(inner: ISqlStorage): ISqlStorage {
  const wrappedDomains = new Map<string, object>();

  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "replace") {
        return async (
          ...args: Parameters<ISqlStorage["replace"]>
        ): ReturnType<ISqlStorage["replace"]> => {
          const finish = beginSave();
          try {
            const result = await target.replace(...args);
            notifyAllStorageChanged();
            return result;
          } finally {
            finish();
          }
        };
      }

      if (typeof prop === "string" && prop in DOMAIN_MUTATION_METHODS) {
        const domainObj = Reflect.get(target, prop, receiver);
        if (domainObj && typeof domainObj === "object") {
          let wrapped = wrappedDomains.get(prop);
          if (!wrapped) {
            wrapped = wrapDomainProxy(prop as StorageDomain, domainObj as object);
            wrappedDomains.set(prop, wrapped);
          }
          return wrapped;
        }
        return domainObj;
      }

      return Reflect.get(target, prop, receiver);
    },
  });
}

/**
 * Returns the appropriate SQL storage backend for the current environment.
 *
 * - Node server: NodeSqlStorage (external PostgreSQL/Oracle/Azure)
 * - Tauri desktop: TauriSqliteStorage (local SQLite via tauri-plugin-sql)
 * - Web browser: WebSqliteStorage (SQLite WASM with OPFS)
 *
 * The instance is cached for the lifetime of the page.
 */
async function createSqlStorage(): Promise<ISqlStorage> {
  const { forageStorage } = await import("../../globalApi.svelte");
  const { NodeStorage } = await import("../files/nodeStorage");
  if (forageStorage.realStorage instanceof NodeStorage) {
    return wrapWithStorageEvents(forageStorage.realStorage.sql);
  }

  if (isNodeServer) {
    throw new Error(
      "Node SQL storage requires the initialized Node asset storage runtime.",
    );
  }

  if (isCapacitor || isTauri) {
    throw new Error(
      "Tauri/Android local worker bridge is pending hookup (see drivers/sqlite/driver.ts).",
    );
  }

  // Web browser: spawn the local BackendApiRouter + SQLite WASM inside a Dedicated Web Worker.
  const { createWorkerFetchTransport } = await import("../../../api/transport");
  const { RpcSqlStorage } = await import("../../../api/rpcSqlStorage");
  const worker = new Worker(
    new URL(
      "../../../../backend/runtimes/worker/localSqliteWorker.ts",
      import.meta.url,
    ),
    { type: "module" },
  );
  const transport = createWorkerFetchTransport(worker);
  return wrapWithStorageEvents(
    new RpcSqlStorage(transport, "web-sqlite", () => worker.terminate()),
  );
}

export async function getSqlStorage(): Promise<ISqlStorage> {
  if (storageSingleton) return storageSingleton;
  logger.debug`storageSingleton is null`

  storageCreationPromise ??= createSqlStorage();
  try {
    storageSingleton = await storageCreationPromise;
    return storageSingleton;
  } finally {
    storageCreationPromise = null;
  }
}

/**
 * Returns the branch-capable storage contract. Branch features are not allowed
 * to silently fall back to the legacy in-memory branchState implementation.
 */
export async function getSqlBranchStorage(): Promise<SqlBranchStorage> {
  const storage = await getSqlStorage();
  const missing = REQUIRED_BRANCH_STORAGE_METHODS.filter(
    (method) => typeof storage.branch?.[method] !== "function",
  );
  if (missing.length > 0) {
    throw new Error(
      `Persistent chat branch storage is required; missing API: ${missing.join(", ")}`,
    );
  }

  return storage as SqlBranchStorage;
}

/**
 * Returns whether the SQL storage singleton has already been initialized.
 */
export function hasSqlStorage(): boolean {
  return storageSingleton !== null;
}

/**
 * Returns the initialized SQL storage singleton synchronously.
 *
 * @throws Error if {@link getSqlStorage} has not resolved yet.
 */
export function getSqlStorageSync(): ISqlStorage {
  if (!storageSingleton) {
    throw new Error("SQL storage has not been initialized yet.");
  }
  return storageSingleton;
}

/**
 * Reset the cached storage instance (used when switching backends, e.g.
 * after configuring SQL on the Node server).
 */
export function resetSqlStorage(): void {
  storageSingleton = null;
}

export function setSqlStorageForTesting(storage: ISqlStorage | null): void {
  storageSingleton = storage ? wrapWithStorageEvents(storage) : null;
}
