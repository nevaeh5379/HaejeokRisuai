//TODO Files requiring code review
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import {
  SqliteWriteQueue,
  type ISqliteExecutor,
  type SqliteRunResult,
} from "./executor.ts";

interface SqliteWasmDb {
  exec(options: {
    sql: string;
    bind?: SqlBindValue[];
    rowMode?: "object";
    resultRows?: JsonObject[];
  }): void;
  changes(): number;
  close(): void;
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
  const mod = (await import("@sqlite.org/sqlite-wasm")) as unknown as {
    default: () => Promise<{
      oo1: {
        OpfsDb?: new (name: string) => SqliteWasmDb;
        DB: new (name: string, mode?: string) => SqliteWasmDb;
      };
    }>;
  };
  const sqlite3 = await mod.default();
  const hasOpfs = Boolean(sqlite3.oo1.OpfsDb);
  if (!hasOpfs) {
    console.warn(
      "[SqliteWasm] OPFS is unavailable (requires HTTPS or localhost with COOP/COEP headers). Falling back to in-memory SQLite — data will not persist across reloads.",
    );
  }
  const db: SqliteWasmDb = hasOpfs
    ? new sqlite3.oo1.OpfsDb!(`/${filename}`)
    : new sqlite3.oo1.DB(":memory:", "ct");

  db.exec({ sql: "PRAGMA foreign_keys = ON;" });
  db.exec({ sql: "PRAGMA cache_size = -4000;" });
  db.exec({ sql: "PRAGMA temp_store = MEMORY;" });

  const queue = new SqliteWriteQueue();

  const rawExecutor: ISqliteExecutor = {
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
      return resultRows as T[];
    },

    async execute(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<SqliteRunResult> {
      db.exec({
        sql,
        bind: params ? [...params] : undefined,
      });
      return { changes: Number(db.changes?.() ?? 0) };
    },

    async execBatch(sql: string): Promise<void> {
      db.exec({ sql });
    },

    async transaction<T>(fn: (tx: ISqliteExecutor) => Promise<T>): Promise<T> {
      return fn(rawExecutor);
    },

    async close(): Promise<void> {
      db.close();
    },
  };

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
