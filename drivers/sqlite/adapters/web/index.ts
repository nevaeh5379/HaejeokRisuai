import type { SqlBindValue } from "../../../common/sqlDialect.ts";
import type {
  Database as SqliteWasmDatabase,
  SqlValue,
} from "@sqlite.org/sqlite-wasm";
import {
  SqliteWriteQueue,
  copyRows,
  type ISqliteExecutor,
  type SqliteRow,
  type SqliteRunResult,
} from "../executor.ts";
import {
  DEFAULT_WEB_SQLITE_FILENAME,
  loadSqliteWasmModule,
  openWebDatabase,
  pausePoolQuietly,
  type WebSqliteModule,
} from "./openDatabase.ts";
import {
  defaultOpfsEnvironment,
  type WebOpfsEnvironment,
} from "./opfsFiles.ts";

export { LEGACY_MIGRATION_CHUNK_BYTES } from "./legacyMigration.ts";
export {
  DEFAULT_WEB_SQLITE_FILENAME,
  SAH_POOL_CAPACITY,
  SAH_POOL_DIRECTORY,
  type WebSahPoolUtil,
  type WebSqliteModule,
} from "./openDatabase.ts";
export {
  SAH_POOL_MARKER,
  SAH_POOL_MIGRATING_MARKER,
  defaultAllowMemoryFallback,
  openOpfsFileHandle,
  type LegacyMigrationChunkReader,
  type OpfsDirectoryLike,
  type OpfsFileLike,
  type WebOpfsEnvironment,
} from "./opfsFiles.ts";

/**
 * Wraps an opened SQLite WASM database in an unqueued {@link ISqliteExecutor}.
 * 열린 SQLite WASM 데이터베이스를 큐가 없는 {@link ISqliteExecutor}로 감싼다.
 *
 * @param db - Opened SQLite WASM database handle. 열린 SQLite WASM 데이터베이스 핸들.
 * @returns Raw {@link ISqliteExecutor} implementation. 원시 {@link ISqliteExecutor} 구현체.
 */
function createRawExecutor(db: SqliteWasmDatabase): ISqliteExecutor {
  const executor: ISqliteExecutor = {
    query(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<SqliteRow[]> {
      const resultRows: Record<string, SqlValue>[] = [];
      db.exec({
        sql,
        bind: params ? [...params] : undefined,
        rowMode: "object",
        resultRows,
      });
      return Promise.resolve(copyRows(resultRows));
    },

    execute(
      sql: string,
      params?: readonly SqlBindValue[],
    ): Promise<SqliteRunResult> {
      db.exec({ sql, bind: params ? [...params] : undefined });
      return Promise.resolve({ changes: db.changes() });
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
 * Optional overrides for {@link createWebSqliteExecutor} (primarily for tests).
 * {@link createWebSqliteExecutor}의 선택적 재정의 옵션(주로 테스트용).
 */
export interface WebSqliteExecutorOptions {
  readonly sqlite3?: WebSqliteModule;
  readonly env?: WebOpfsEnvironment;
}

/**
 * Creates a Web SQLite executor backed by `@sqlite.org/sqlite-wasm` using the
 * `opfs-sahpool` VFS (`/.risuai-sahpool-v1`) when available inside a Dedicated
 * Web Worker, migrating legacy OPFS root databases in bounded chunks, and
 * falling back to legacy `OpfsDb` when SAH pool APIs are unavailable.
 * Dedicated Web Worker에서 사용 가능한 경우 `opfs-sahpool` VFS(`/.risuai-sahpool-v1`)를
 * 사용하는 `@sqlite.org/sqlite-wasm` 기반 웹 SQLite 실행기를 생성한다. 레거시 OPFS 루트
 * 데이터베이스를 제한된 청크로 마이그레이션하며, SAH 풀 API를 사용할 수 없으면 레거시
 * `OpfsDb`로 폴백한다.
 *
 * @param filename - Database file name inside OPFS (default `"risuai-local.sqlite3"`). OPFS 내부 데이터베이스 파일 이름(기본값 `"risuai-local.sqlite3"`).
 * @param options - Optional pre-initialized module and OPFS environment hooks. 선택적 사전 초기화 모듈 및 OPFS 환경 훅.
 * @returns An initialized {@link ISqliteExecutor}. 초기화된 {@link ISqliteExecutor}.
 */
export async function createWebSqliteExecutor(
  filename = DEFAULT_WEB_SQLITE_FILENAME,
  options?: WebSqliteExecutorOptions,
): Promise<ISqliteExecutor> {
  const sqlite3 = options?.sqlite3 ?? (await loadSqliteWasmModule());
  const env = options?.env ?? defaultOpfsEnvironment;
  const { db, vfs, sahPool } = await openWebDatabase(sqlite3, filename, env);

  try {
    // Do not force WAL for the SAH-pool VFS: SAH-pool imports disable WAL and
    // rollback journal avoids multi-megabyte Firefox checkpoint bursts.
    if (vfs === "opfs") {
      db.exec({ sql: "PRAGMA journal_mode = WAL;" });
    } else if (vfs === "opfs-sahpool") {
      db.exec({ sql: "PRAGMA journal_mode = DELETE;" });
    }
    db.exec({ sql: "PRAGMA foreign_keys = ON;" });
    db.exec({ sql: "PRAGMA cache_size = -4000;" });
    db.exec({ sql: "PRAGMA temp_store = MEMORY;" });
  } catch (error) {
    try {
      db.close();
    } catch {
      // Preserve the initialization error.
    }
    pausePoolQuietly(sahPool);
    throw error;
  }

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
    close: () =>
      queue.run(async () => {
        try {
          await rawExecutor.close();
        } finally {
          pausePoolQuietly(sahPool);
        }
      }),
  };
}
