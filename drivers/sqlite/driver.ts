//TODO Files requiring code review
import type {
  DriverConfig,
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
    config: DriverConfig,
  ) => Promise<ISqliteExecutor> | ISqliteExecutor;
}): IStorageDriver {
  return {
    manifest: {
      ...sqliteDriverManifest,
      platforms: [options.platform],
    },

    async testConnection(
      config: DriverConfig,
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

    async createStorage(config: DriverConfig) {
      const executor = await options.createExecutor(config);
      const storage = new SqliteStorage(executor, options.backendKind);
      try {
        await storage.init();
      } catch (error) {
        await executor.close().catch(() => {});
        throw error;
      }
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
function configuredFilename(
  config: DriverConfig,
  fallback: string | undefined,
): string | undefined {
  if (typeof config.filename !== "string" || !config.filename.trim()) {
    return fallback;
  }
  return config.filename.trim();
}

async function createWebExecutor(config: DriverConfig) {
  const { createWasmSqliteExecutor } = await import(
    "./adapters/wasmAdapter.ts"
  );
  return createWasmSqliteExecutor(
    configuredFilename(config, "risuai-local.sqlite3"),
  );
}

async function createTauriExecutor(config: DriverConfig) {
  const { createTauriSqliteExecutor } = await import(
    "./adapters/tauriAdapter.ts"
  );
  return createTauriSqliteExecutor(configuredFilename(config, undefined));
}

async function createAndroidExecutor(config: DriverConfig) {
  const { createCapacitorSqliteExecutor } = await import(
    "./adapters/capacitorAdapter.ts"
  );
  return createCapacitorSqliteExecutor(
    configuredFilename(config, "risuai-local"),
  );
}

async function createNodeExecutor(config: DriverConfig) {
  const { createNodeSqliteExecutor } = await import(
    "./adapters/nodeAdapter.ts"
  );
  return createNodeSqliteExecutor(configuredFilename(config, ":memory:"));
}

const platformDrivers = {
  web: {
    backendKind: "web-sqlite" as const,
    createExecutor: createWebExecutor,
  },
  tauri: {
    backendKind: "tauri-sqlite" as const,
    createExecutor: createTauriExecutor,
  },
  android: {
    backendKind: "capacitor-sqlite" as const,
    createExecutor: createAndroidExecutor,
  },
  node: {
    backendKind: "node" as const,
    createExecutor: createNodeExecutor,
  },
} satisfies Record<
  DriverPlatform,
  {
    backendKind: SqlBackendKind;
    createExecutor: (config: DriverConfig) => Promise<ISqliteExecutor>;
  }
>;

export function createPlatformSqliteDriver(
  platform: DriverPlatform,
): IStorageDriver {
  const definition = platformDrivers[platform];
  return createSqliteDriver({
    platform,
    backendKind: definition.backendKind,
    createExecutor: definition.createExecutor,
  });
}
