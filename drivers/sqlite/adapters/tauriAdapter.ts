//TODO Files requiring code review
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import {
  splitSqlStatements,
  SqliteWriteQueue,
  type ISqliteExecutor,
  type SqliteRunResult,
} from "./executor.ts";

interface TauriSqlDatabase {
  select<T>(query: string, bindValues?: SqlBindValue[]): Promise<T>;
  execute(
    query: string,
    bindValues?: SqlBindValue[],
  ): Promise<{ rowsAffected: number }>;
  close(): Promise<boolean>;
}

/**
 * Creates a Tauri desktop SQLite executor backed by `@tauri-apps/plugin-sql`.
 *
 * @param databasePath - Optional explicit SQLite file path; defaults to `<appDataDir>/risuai-local.sqlite3`.
 * @returns An initialized {@link ISqliteExecutor}.
 */
export async function createTauriSqliteExecutor(
  databasePath?: string,
): Promise<ISqliteExecutor> {
  const sqlMod = (await import("@tauri-apps/plugin-sql")) as unknown as {
    default: { load(path: string): Promise<TauriSqlDatabase> };
  };

  let targetPath = databasePath;
  if (!targetPath) {
    const pathMod = await import("@tauri-apps/api/path");
    const appDir = await pathMod.appDataDir();
    targetPath = await pathMod.join(appDir, "risuai-local.sqlite3");
  }

  const db = await sqlMod.default.load(`sqlite:${targetPath}`);
  await db.execute("PRAGMA foreign_keys = ON;");
  await db.execute("PRAGMA journal_mode = WAL;");
  await db.execute("PRAGMA cache_size = -4000;");

  const queue = new SqliteWriteQueue();

  const rawExecutor: ISqliteExecutor = {
    async query<T = JsonObject>(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<T[]> {
      return db.select<T[]>(sql, params ? [...params] : []);
    },

    async execute(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<SqliteRunResult> {
      const res = await db.execute(sql, params ? [...params] : []);
      return { changes: Number(res?.rowsAffected ?? 0) };
    },

    async execBatch(sql: string): Promise<void> {
      for (const stmt of splitSqlStatements(sql)) {
        await db.execute(stmt);
      }
    },

    async transaction<T>(fn: (tx: ISqliteExecutor) => Promise<T>): Promise<T> {
      return fn(rawExecutor);
    },

    async close(): Promise<void> {
      await db.close();
    },
  };

  return {
    query: (sql, params) => rawExecutor.query(sql, params),
    execute: (sql, params) => rawExecutor.execute(sql, params),
    execBatch: (sql) => queue.run(() => rawExecutor.execBatch(sql)),
    transaction: <T>(fn: (tx: ISqliteExecutor) => Promise<T>) =>
      queue.run(async () => {
        await db.execute("BEGIN IMMEDIATE");
        try {
          const result = await fn(rawExecutor);
          await db.execute("COMMIT");
          return result;
        } catch (error) {
          await db.execute("ROLLBACK").catch(() => {});
          throw error;
        }
      }),
    close: () => queue.run(() => rawExecutor.close()),
  };
}
