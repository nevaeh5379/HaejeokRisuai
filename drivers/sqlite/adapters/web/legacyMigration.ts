import type {
  Database as SqliteWasmDatabase,
  SqlValue,
} from "@sqlite.org/sqlite-wasm";
import type {
  LegacyMigrationChunkReader,
  WebOpfsEnvironment,
} from "./opfsFiles.ts";
import {
  clearMigratingMarkerBestEffort,
  writeMarkerBestEffort,
  writeMigratingMarkerBestEffort,
} from "./opfsFiles.ts";
import type { WebSahPoolUtil, WebSqliteModule } from "./openDatabase.ts";
import { readOpfsDbConstructor, validateDatabaseFile } from "./openDatabase.ts";

/**
 * Chunk size (4 MiB) used when streaming a legacy OPFS database into the SAH
 * pool so migration avoids holding two full database copies in RAM (especially
 * important on iOS Safari's tight per-tab memory budget).
 * 레거시 OPFS 데이터베이스를 SAH 풀로 스트리밍할 때 사용하는 청크 크기(4 MiB).
 * 마이그레이션 중 메모리에 전체 DB 복사본 두 개가 동시에 올라가는 것을 방지한다
 * (특히 탭당 메모리 제한이 엄격한 iOS Safari 환경에서 중요함).
 */
export const LEGACY_MIGRATION_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * Attempts to fold all legacy WAL pages into the main database file via
 * `PRAGMA wal_checkpoint(TRUNCATE)`. Returns `true` only when SQLite confirms
 * no busy readers and zero uncheckpointed frames remain.
 * `PRAGMA wal_checkpoint(TRUNCATE)`로 모든 레거시 WAL 페이지를 메인 데이터베이스
 * 파일에 병합한다. SQLite가 대기 중인 리더가 없고 미체크포인트 프레임이 0임을
 * 확인한 경우에만 `true`를 반환한다.
 *
 * @param legacy - Opened legacy OPFS database handle. 열린 레거시 OPFS 데이터베이스 핸들.
 * @returns `true` if the on-disk main file is self-contained. 디스크의 메인 파일이 완결 상태이면 `true`.
 */
function tryCheckpointLegacyWal(legacy: SqliteWasmDatabase): boolean {
  try {
    const rows: Record<string, SqlValue>[] = [];
    legacy.exec({
      sql: "PRAGMA wal_checkpoint(TRUNCATE);",
      rowMode: "object",
      resultRows: rows,
    });
    const row = rows.at(0);
    return (
      row !== undefined && row.busy === 0 && row.log === row.checkpointed
    );
  } catch {
    return false;
  }
}

/**
 * Prepares the legacy database payload for `pool.importDb`, preferring a
 * bounded-memory OPFS chunk stream after WAL truncation and falling back to
 * `sqlite3_js_db_export` if WAL could not be folded or chunked reading is
 * unavailable.
 * `pool.importDb`용 레거시 데이터베이스 입력을 준비한다. WAL 절단 후 제한된
 * 메모리의 OPFS 청크 스트림을 우선 사용하며, WAL 병합이 불가능하거나 청크 읽기를
 * 사용할 수 없으면 `sqlite3_js_db_export`로 폴백한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @param OpfsDb - Legacy `OpfsDb` constructor. 레거시 `OpfsDb` 생성자.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Chunk stream callback or serialized bytes. 청크 스트림 콜백 또는 직렬화 바이트.
 */
async function readLegacyMigrationSource(
  sqlite3: WebSqliteModule,
  OpfsDb: NonNullable<WebSqliteModule["oo1"]["OpfsDb"]>,
  dbPath: string,
  env: WebOpfsEnvironment,
): Promise<Uint8Array | LegacyMigrationChunkReader> {
  const legacy = new OpfsDb(dbPath);
  let exported: Uint8Array | null = null;
  try {
    const checkpointed = tryCheckpointLegacyWal(legacy);
    if (!checkpointed || !env.readOpfsRootFileChunks) {
      exported = sqlite3.capi.sqlite3_js_db_export(legacy);
    }
  } finally {
    legacy.close();
  }

  if (exported) return exported;

  if (env.readOpfsRootFileChunks) {
    const chunkReader = await env.readOpfsRootFileChunks(
      dbPath,
      LEGACY_MIGRATION_CHUNK_BYTES,
    );
    if (chunkReader) return chunkReader;
  }

  const fallbackLegacy = new OpfsDb(dbPath);
  try {
    return sqlite3.capi.sqlite3_js_db_export(fallbackLegacy);
  } finally {
    fallbackLegacy.close();
  }
}

/**
 * Migrates an existing legacy OPFS root SQLite database into the SAH pool,
 * streaming in bounded chunks when possible to avoid large memory spikes.
 * 기존 레거시 OPFS 루트 SQLite 데이터베이스를 SAH 풀로 마이그레이션하며,
 * 메모리 스파이크를 방지하기 위해 가능할 때 제한된 청크 단위로 스트리밍한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @param pool - Active SAH pool handle. 활성 SAH 풀 핸들.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Opened migrated database handle inside the SAH pool. SAH 풀 내부에서 열린 마이그레이션된 데이터베이스 핸들.
 */
export async function migrateLegacyDatabase(
  sqlite3: WebSqliteModule,
  pool: WebSahPoolUtil,
  dbPath: string,
  env: WebOpfsEnvironment,
): Promise<SqliteWasmDatabase> {
  const OpfsDb = readOpfsDbConstructor(sqlite3);
  if (!OpfsDb) {
    throw new Error(
      "Legacy OPFS database exists, but OpfsDb is unavailable to migrate it to SAH pool.",
    );
  }

  const migrationSource = await readLegacyMigrationSource(
    sqlite3,
    OpfsDb,
    dbPath,
    env,
  );

  await writeMigratingMarkerBestEffort(env, dbPath);
  try {
    await pool.importDb(dbPath, migrationSource);
    const migrated = new pool.OpfsSAHPoolDb(dbPath);
    try {
      validateDatabaseFile(migrated);
    } catch (error) {
      migrated.close();
      pool.unlink(dbPath);
      throw error;
    }
    await writeMarkerBestEffort(env, dbPath);
    await clearMigratingMarkerBestEffort(env);
    return migrated;
  } catch (error) {
    pool.unlink(dbPath);
    await clearMigratingMarkerBestEffort(env);
    throw new Error(
      `Failed to migrate browser SQLite database to SAH pool: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}
