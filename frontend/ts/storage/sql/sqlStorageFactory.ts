import { createSqlMessageMutations } from "./sqlCommitCoordinator";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { SqlCommit, SqlCommitResult } from "./sqlCommit";
import { beginSave } from "./saveActivity.svelte";
import { isCapacitor, isTauri, isNodeServer } from "../../platform";

let storageSingleton: ISqlStorage | null = null;
let storageCreationPromise: Promise<ISqlStorage> | null = null;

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

/**
 * Wraps a storage backend so that every `commit()` call is serialised.
 * Multiple domain stores (character, settings, message, adapter) share one
 * `baseRevision`; without serialisation their debounced commits race against
 * each other — the first to reach the server bumps the revision and every
 * subsequent commit in the same flush wave gets a 409 conflict.
 *
 * The wrapper chains commits so each one reads `getRevision()` *after* the
 * previous one has updated it, eliminating same-client conflicts.
 */
function wrapWithSerializedCommits(inner: ISqlStorage): ISqlStorage {
  let commitChain: Promise<unknown> = Promise.resolve();
  let message: ISqlStorage["message"] | undefined;
  let branch: ISqlStorage["branch"] | undefined;

  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "commit") {
        return async (commit: SqlCommit): Promise<SqlCommitResult> => {
          const run = async (): Promise<SqlCommitResult> => {
            if (commit.action !== "illustration") {
              commit.baseRevision = target.getRevision();
            }
            return await target.commit(commit);
          };
          commitChain = commitChain.then(run, run);
          return commitChain as Promise<SqlCommitResult>;
        };
      }

      if (prop === "message") {
        return (message ??= {
          ...target.message,
          ...createSqlMessageMutations(receiver),
        });
      }

      if (prop === "branch") {
        if (!target.branch) return target.branch;
        return (branch ??= new Proxy(target.branch, {
          get(branch, method, receiver) {
            const original = Reflect.get(branch, method, receiver);
            if (
              (method === "create" || method === "activate") &&
              typeof original === "function"
            ) {
              return async (...args: unknown[]) => {
                const finish = beginSave();
                try {
                  return await original.apply(branch, args);
                } finally {
                  finish();
                }
              };
            }

            return original;
          },
        }));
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
 * The instance is cached for the lifetime of the page. Commits are serialised
 * so concurrent domain stores don't race on the shared revision.
 */
async function createSqlStorage(): Promise<ISqlStorage> {
  const { forageStorage } = await import("../../globalApi.svelte");
  const { NodeStorage } = await import("../files/nodeStorage");
  if (forageStorage.realStorage instanceof NodeStorage) {
    return wrapWithSerializedCommits(
      forageStorage.realStorage.sql,
    );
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
  return wrapWithSerializedCommits(
    new RpcSqlStorage(transport, "web-sqlite", () => worker.terminate()),
  );
}

export async function getSqlStorage(): Promise<ISqlStorage> {
  if (storageSingleton) return storageSingleton;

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
 * Reset the cached storage instance (used when switching backends, e.g.
 * after configuring SQL on the Node server).
 */
export function resetSqlStorage(): void {
  storageSingleton = null;
}

export function setSqlStorageForTesting(storage: ISqlStorage | null): void {
  storageSingleton = storage ? wrapWithSerializedCommits(storage) : null;
}
