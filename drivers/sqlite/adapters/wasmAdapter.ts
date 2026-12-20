//TODO Files requiring code review
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import type { SqliteWasmDatabase } from "@sqlite.org/sqlite-wasm";
import {
  SqliteWriteQueue,
  copyRows,
  type ISqliteExecutor,
  type SqliteRunResult,
} from "./executor.ts";

function createRawExecutor(db: SqliteWasmDatabase): ISqliteExecutor {
  const executor: ISqliteExecutor = {
    async query<T = JsonObject>(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<T[]> {
      const resultRows: JsonObject[] = [];
      db.exec({
        sql,
        bind: params ? [...params] : undefined,
        rowMode: "object",
        resultRows,
      });
      return copyRows<T>(resultRows);
    },

    async execute(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<SqliteRunResult> {
      db.exec({ sql, bind: params ? [...params] : undefined });
      return { changes: Number(db.changes()) };
    },

    async execBatch(sql: string): Promise<void> {
      db.exec({ sql });
    },

    async transaction<T>(fn: (tx: ISqliteExecutor) => Promise<T>): Promise<T> {
      return fn(executor);
    },

    async close(): Promise<void> {
      db.close();
    },
  };
  return executor;
}

/**
 * Creates a Web SQLite executor backed by `@sqlite.org/sqlite-wasm` using OPFS
 * persistence when available inside a Dedicated Web Worker, falling back to an
 * in-memory database when OPFS is unavailable.
 *
 * @param filename - Database file name inside OPFS (default `"risuai-local.sqlite3"`).
 * @returns An initialized {@link ISqliteExecutor}.
 */
export async function createWasmSqliteExecutor(
  filename = "risuai-local.sqlite3",
): Promise<ISqliteExecutor> {
  const mod = await import("@sqlite.org/sqlite-wasm");
  const sqlite3 = await mod.default();
  const OpfsDb = sqlite3.oo1.OpfsDb;
  if (!OpfsDb) {
    console.warn(
      "[SqliteWasm] OPFS is unavailable (requires HTTPS or localhost with COOP/COEP headers). Falling back to in-memory SQLite — data will not persist across reloads.",
    );
  }
  const db: SqliteWasmDatabase = OpfsDb
    ? new OpfsDb(`/${filename}`)
    : new sqlite3.oo1.DB(":memory:", "ct");

  db.exec({ sql: "PRAGMA foreign_keys = ON;" });
  db.exec({ sql: "PRAGMA cache_size = -4000;" });
  db.exec({ sql: "PRAGMA temp_store = MEMORY;" });

  const queue = new SqliteWriteQueue();
  const rawExecutor = createRawExecutor(db);

  return {
    query: (sql, params) => rawExecutor.query(sql, params),
    execute: (sql, params) => rawExecutor.execute(sql, params),
    execBatch: (sql) => queue.run(() => rawExecutor.execBatch(sql)),
    transaction: <T>(fn: (tx: ISqliteExecutor) => Promise<T>) =>
      queue.run(async () => {
        db.exec({ sql: "BEGIN IMMEDIATE" });
        try {
          const result = await fn(rawExecutor);
          db.exec({ sql: "COMMIT" });
          return result;
        } catch (error) {
          try {
            db.exec({ sql: "ROLLBACK" });
          } catch {
            // Ignore rollback errors if transaction already aborted.
          }
          throw error;
        }
      }),
    close: () => queue.run(() => rawExecutor.close()),
  };
}
