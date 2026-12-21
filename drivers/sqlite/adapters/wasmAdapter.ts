//TODO Files requiring code review
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import type {
  Database as SqliteWasmDatabase,
  SqlValue,
} from "@sqlite.org/sqlite-wasm";
import {
  SqliteWriteQueue,
  copyRows,
  type ISqliteExecutor,
  type SqliteRunResult,
} from "./executor.ts";

function createRawExecutor(db: SqliteWasmDatabase): ISqliteExecutor {
  const executor: ISqliteExecutor = {
    query<T = JsonObject>(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<T[]> {
      const resultRows: Record<string, SqlValue>[] = [];
      db.exec({
        sql,
        bind: params ? [...params] : undefined,
        rowMode: "object",
        resultRows,
      });
      return Promise.resolve(copyRows<T>(resultRows));
    },

    execute(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<SqliteRunResult> {
      db.exec({ sql, bind: params ? [...params] : undefined });
      return Promise.resolve({ changes: Number(db.changes()) });
    },

    execBatch(sql: string): Promise<void> {
      db.exec({ sql });
      return Promise.resolve();
    },

    async transaction<T>(fn: (tx: ISqliteExecutor) => Promise<T>): Promise<T> {
      return await fn(executor);
    },

    close(): Promise<void> {
      db.close();
      return Promise.resolve();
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
  const OpfsDb: typeof sqlite3.oo1.OpfsDb | undefined = Object.hasOwn(
    sqlite3.oo1,
    "OpfsDb",
  )
    ? sqlite3.oo1.OpfsDb
    : undefined;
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
