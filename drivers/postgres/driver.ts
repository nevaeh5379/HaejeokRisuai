//TODO Files requiring code review
import { Pool } from "pg";
import type {
  DriverConnectionTestResult,
  IStorageDriver,
  StorageDriverManifest,
} from "../../shared/storage/src/driverSpi.ts";
import { PostgresStorage } from "./storage.ts";

/** Built-in PostgreSQL storage driver manifest. */
export const postgresDriverManifest: StorageDriverManifest = {
  id: "postgres",
  name: "PostgreSQL",
  version: "1.0.0",
  apiVersion: "1.0",
  builtIn: true,
  description: "Official PostgreSQL relational storage driver (Kysely + pg).",
  platforms: ["node"],
  configSchema: [
    {
      key: "connectionString",
      label: "Connection URL",
      type: "secret",
      required: true,
      placeholder: "postgres://user:password@localhost:5432/risuai",
      description: "PostgreSQL connection URI.",
    },
    {
      key: "poolMax",
      label: "Max Pool Size",
      type: "number",
      required: false,
      default: 10,
      description: "Maximum number of concurrent connections in the pool.",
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

function resolvePostgresConfig(config: Record<string, unknown>): {
  connectionString: string;
  poolMax: number;
} {
  const connectionString =
    typeof config.connectionString === "string"
      ? config.connectionString.trim()
      : "";
  const rawPoolMax = Number(config.poolMax ?? 10);
  const poolMax =
    Number.isInteger(rawPoolMax) && rawPoolMax > 0 ? rawPoolMax : 10;
  return { connectionString, poolMax };
}

/** Official built-in PostgreSQL implementation of {@link IStorageDriver}. */
export const postgresDriver: IStorageDriver = {
  manifest: postgresDriverManifest,

  validateConfig(config) {
    const { connectionString } = resolvePostgresConfig(config);
    if (!connectionString) {
      return { valid: false, error: "connectionString is required" };
    }
    return { valid: true };
  },

  async testConnection(
    config: Record<string, unknown>,
  ): Promise<DriverConnectionTestResult> {
    const { connectionString } = resolvePostgresConfig(config);
    if (!connectionString) {
      return { ok: false, error: "connectionString is required" };
    }
    const pool = new Pool({
      connectionString,
      max: 1,
      connectionTimeoutMillis: 5000,
    });
    try {
      await pool.query("SELECT 1");
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await pool.end().catch(() => {});
    }
  },

  async createStorage(config: Record<string, unknown>) {
    const { connectionString, poolMax } = resolvePostgresConfig(config);
    if (!connectionString) {
      throw new Error("PostgreSQL driver requires connectionString");
    }
    const storage = new PostgresStorage(connectionString, poolMax);
    await storage.init();
    return storage;
  },
};

export default postgresDriver;
