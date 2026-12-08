//TODO Files requiring code review
import type {
  DriverConnectionTestResult,
  DriverPlatform,
  IStorageDriver,
  StorageDriverManifest,
} from "../../shared/storage/src/driverSpi.ts";
import type { SqlBackendKind } from "../../shared/storage/src/sqlStorage.ts";
import type { ISqliteExecutor } from "./adapters/executor.ts";
import { SqliteStorage } from "./storage.ts";

/** Built-in SQLite storage driver manifest. */
export const sqliteDriverManifest: StorageDriverManifest = {
  id: "sqlite",
  name: "SQLite",
  version: "1.0.0",
  apiVersion: "1.0",
  builtIn: true,
  description:
    "Official SQLite relational storage driver (Web WASM/OPFS, Tauri, Capacitor Android, and Node).",
  platforms: ["web", "tauri", "android", "node"],
  configSchema: [
    {
      key: "filename",
      label: "Database File",
      type: "string",
      required: false,
      default: "risuai-local.sqlite3",
      placeholder: "risuai-local.sqlite3",
      description: "SQLite database filename or path.",
    },
  ],
  capabilities: {
    revisionRestore: true,
    explorer: true,
    fullTextSearch: true,
    coldStorage: true,
    assetCatalog: true,
  },
};

/**
 * Factory that wraps a runtime-specific {@link ISqliteExecutor} creator into a
 * standard {@link IStorageDriver}.
 *
 * @param options - Platform target, backend kind, and executor factory.
 * @returns Configured {@link IStorageDriver} implementation.
 */
export function createSqliteDriver(options: {
  platform: DriverPlatform;
  backendKind: SqlBackendKind;
  createExecutor: (
    config: Record<string, unknown>,
  ) => Promise<ISqliteExecutor> | ISqliteExecutor;
}): IStorageDriver {
  return {
    manifest: {
      ...sqliteDriverManifest,
      platforms: [options.platform],
    },

    async testConnection(
      config: Record<string, unknown>,
    ): Promise<DriverConnectionTestResult> {
      let executor: ISqliteExecutor | null = null;
      try {
        executor = await options.createExecutor(config);
        await executor.query("SELECT 1 AS ok");
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        if (executor) await executor.close().catch(() => {});
      }
    },

    async createStorage(config: Record<string, unknown>) {
      const executor = await options.createExecutor(config);
      const storage = new SqliteStorage(executor, options.backendKind);
      await storage.init();
      return storage;
    },
  };
}

/**
 * Creates the built-in SQLite driver for the requested runtime platform using
 * lazy dynamic imports so browser/Android bundles never pull in Node modules.
 *
 * @param platform - Target runtime platform (`"web"`, `"tauri"`, `"android"`, or `"node"`).
 * @returns Configured {@link IStorageDriver} for the target platform.
 */
export function createPlatformSqliteDriver(
  platform: DriverPlatform,
): IStorageDriver {
  if (platform === "web") {
    return createSqliteDriver({
      platform: "web",
      backendKind: "web-sqlite",
      createExecutor: async (config) => {
        const { createWasmSqliteExecutor } = await import(
          "./adapters/wasmAdapter.ts"
        );
        const filename =
          typeof config.filename === "string" && config.filename.trim()
            ? config.filename.trim()
            : "risuai-local.sqlite3";
        return createWasmSqliteExecutor(filename);
      },
    });
  }

  if (platform === "tauri") {
    return createSqliteDriver({
      platform: "tauri",
      backendKind: "tauri-sqlite",
      createExecutor: async (config) => {
        const { createTauriSqliteExecutor } = await import(
          "./adapters/tauriAdapter.ts"
        );
        const filename =
          typeof config.filename === "string" && config.filename.trim()
            ? config.filename.trim()
            : undefined;
        return createTauriSqliteExecutor(filename);
      },
    });
  }

  if (platform === "android") {
    return createSqliteDriver({
      platform: "android",
      backendKind: "capacitor-sqlite",
      createExecutor: async (config) => {
        const { createCapacitorSqliteExecutor } = await import(
          "./adapters/capacitorAdapter.ts"
        );
        const filename =
          typeof config.filename === "string" && config.filename.trim()
            ? config.filename.trim()
            : "risuai-local.sqlite3";
        return createCapacitorSqliteExecutor(filename);
      },
    });
  }

  return createSqliteDriver({
    platform: "node",
    backendKind: "node",
    createExecutor: async (config) => {
      const { createNodeSqliteExecutor } = await import(
        "./adapters/nodeAdapter.ts"
      );
      const filename =
        typeof config.filename === "string" && config.filename.trim()
          ? config.filename.trim()
          : ":memory:";
      return createNodeSqliteExecutor(filename);
    },
  });
}
