//TODO Files requiring code review
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import {
  SqliteWriteQueue,
  copyRows,
  type ISqliteExecutor,
  type SqliteRunResult,
} from "./executor.ts";

function normalizeBind(params?: readonly SqlBindValue[]): SQLInputValue[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (typeof value !== "boolean") return value;
    return value ? 1 : 0;
  });
}

/**
 * Builds the unqueued executor methods over a `node:sqlite` database instance.
 * `node:sqlite` 데이터베이스 인스턴스 위의 비큐 실행기 메서드를 생성함.
 *
 * @param db - Open Node SQLite database instance. 열린 Node SQLite 데이터베이스 인스턴스.
 * @returns Raw SQLite executor. 원시 SQLite 실행기.
 */
function createRawExecutor(db: DatabaseSync): ISqliteExecutor {
  const rawExecutor: ISqliteExecutor = {
    query<T = JsonObject>(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<T[]> {
      const stmt = db.prepare(sql);
      return Promise.resolve(copyRows<T>(stmt.all(...normalizeBind(params))));
    },

    execute(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<SqliteRunResult> {
      const stmt = db.prepare(sql);
      const info = stmt.run(...normalizeBind(params));
      return Promise.resolve({ changes: Number(info.changes) });
    },

    execBatch(sql: string): Promise<void> {
      db.exec(sql);
      return Promise.resolve();
    },

    async transaction<T>(fn: (tx: ISqliteExecutor) => Promise<T>): Promise<T> {
      // Nested transaction call inside an active transaction reuses the active scope.
      return await fn(rawExecutor);
    },

    close(): Promise<void> {
      db.close();
      return Promise.resolve();
    },
  };
  return rawExecutor;
}

/**
 * Creates a real SQLite executor backed by Node's built-in `node:sqlite`
 * (`DatabaseSync`), configured with WAL mode and bounded cache memory.
 * WAL 모드와 제한된 캐시 메모리로 구성된 Node 내장 `node:sqlite` 기반 SQLite 실행기를 생성함.
 *
 * @param filename - File path or `":memory:"` for an ephemeral real SQLite database. 파일 경로 또는 임시 인메모리 DB용 `":memory:"`.
 * @returns An {@link ISqliteExecutor} connected to the SQLite database. SQLite 데이터베이스에 연결된 {@link ISqliteExecutor}.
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
  const rawExecutor = createRawExecutor(db);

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
