//TODO Files requiring code review
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  SqliteWriteQueue,
  type ISqliteExecutor,
  type SqliteRunResult,
} from "./executor.ts";

function normalizeBind(params?: readonly unknown[]): SQLInputValue[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "bigint" ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    return JSON.stringify(value);
  });
}

/**
 * Creates a real SQLite executor backed by Node's built-in `node:sqlite`
 * (`DatabaseSync`), configured with WAL mode and bounded cache memory.
 *
 * @param filename - File path or `":memory:"` for an ephemeral real SQLite database.
 * @returns An {@link ISqliteExecutor} connected to the SQLite database.
 */
export function createNodeSqliteExecutor(
  filename = ":memory:",
): ISqliteExecutor {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA foreign_keys = ON;");
  if (filename !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA cache_size = -4000;");
  db.exec("PRAGMA temp_store = FILE;");

  const queue = new SqliteWriteQueue();

  const rawExecutor: ISqliteExecutor = {
    async query<T = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const stmt = db.prepare(sql);
      return stmt.all(...normalizeBind(params)) as T[];
    },

    async execute(
      sql: string,
      params?: readonly unknown[],
    ): Promise<SqliteRunResult> {
      const stmt = db.prepare(sql);
      const info = stmt.run(...normalizeBind(params));
      return { changes: Number(info.changes ?? 0) };
    },

    async execBatch(sql: string): Promise<void> {
      db.exec(sql);
    },

    async transaction<T>(fn: (tx: ISqliteExecutor) => Promise<T>): Promise<T> {
      // Nested transaction call inside an active transaction reuses the active scope.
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
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(rawExecutor);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // Ignore rollback errors if transaction already aborted.
          }
          throw error;
        }
      }),
    close: () => queue.run(() => rawExecutor.close()),
  };
}
