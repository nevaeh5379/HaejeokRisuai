import type {
  Database as SqliteWasmDatabase,
  SAHPoolUtil,
  SqlValue,
  Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import { migrateLegacyDatabase } from "./legacyMigration.ts";
import {
  defaultAllowMemoryFallback,
  writeMarkerBestEffort,
  type WebOpfsEnvironment,
} from "./opfsFiles.ts";

/**
 * Default SQLite database filename inside OPFS.
 * OPFS 내부의 기본 SQLite 데이터베이스 파일 이름.
 */
export const DEFAULT_WEB_SQLITE_FILENAME = "risuai-local.sqlite3";

/**
 * OPFS directory name used by the `opfs-sahpool` VFS. Must remain identical to
 * the `b7870` path so existing browser databases are opened in place.
 * `opfs-sahpool` VFS가 사용하는 OPFS 디렉토리 이름. 기존 브라우저 데이터베이스를
 * 제자리에서 열 수 있도록 `b7870` 경로와 동일하게 유지해야 한다.
 */
export const SAH_POOL_DIRECTORY = "/.risuai-sahpool-v1";

/**
 * Minimum number of SyncAccessHandle slots reserved in the SAH pool.
 * SAH 풀에 예약할 SyncAccessHandle 슬롯의 최소 개수.
 */
export const SAH_POOL_CAPACITY = 8;

/**
 * Narrow structural subset of `SAHPoolUtil` required by the web SQLite adapter.
 * 웹 SQLite 어댑터가 필요로 하는 `SAHPoolUtil`의 최소 구조적 부분집합.
 */
export type WebSahPoolUtil = Pick<
  SAHPoolUtil,
  | "OpfsSAHPoolDb"
  | "getFileNames"
  | "importDb"
  | "reserveMinimumCapacity"
  | "unlink"
  | "pauseVfs"
  | "isPaused"
  | "unpauseVfs"
>;

/**
 * Narrow structural subset of `@sqlite.org/sqlite-wasm`'s initialized module
 * required by the web SQLite adapter.
 * 웹 SQLite 어댑터가 필요로 하는 `@sqlite.org/sqlite-wasm` 초기화 모듈의 최소 구조적 부분집합.
 */
export interface WebSqliteModule {
  readonly oo1: {
    readonly OpfsDb?: Sqlite3Static["oo1"]["OpfsDb"];
    readonly DB: Sqlite3Static["oo1"]["DB"];
  };
  readonly capi: {
    readonly sqlite3_js_db_export: (db: SqliteWasmDatabase) => Uint8Array;
  };
  readonly installOpfsSAHPoolVfs?: (opts: {
    directory?: string;
    initialCapacity?: number;
    preserveOnInitFailure?: boolean;
    forceReinitIfPreviouslyFailed?: boolean;
    clearOnInit?: boolean;
    name?: string;
  }) => Promise<WebSahPoolUtil>;
}

export type WebVfsKind = "opfs-sahpool" | "opfs" | "memory";

export interface OpenedWebDatabase {
  readonly db: SqliteWasmDatabase;
  readonly vfs: WebVfsKind;
  readonly sahPool: WebSahPoolUtil | null;
}

let cachedSqliteModulePromise: Promise<Sqlite3Static> | null = null;

/**
 * Loads and caches the `@sqlite.org/sqlite-wasm` module within the current
 * worker so worker-local executors share one SQLite WASM instance and SAH pool.
 * Clears the cached promise if initialization rejects so subsequent retries can
 * recover cleanly.
 * 현재 워커 안에서 `@sqlite.org/sqlite-wasm` 모듈을 로드하고 캐시하여 워커 내부
 * 실행기들이 하나의 SQLite WASM 인스턴스와 SAH 풀을 공유하게 한다. 초기화가 실패하면
 * 캐시된 프로미스를 비워 이후 재시도가 정상적으로 복구되도록 한다.
 *
 * @returns Shared initialized {@link Sqlite3Static} module. 공유되는 초기화된 {@link Sqlite3Static} 모듈.
 */
export async function loadSqliteWasmModule(): Promise<Sqlite3Static> {
  if (!cachedSqliteModulePromise) {
    cachedSqliteModulePromise = import("@sqlite.org/sqlite-wasm").then((mod) =>
      mod.default(),
    );
  }
  try {
    return await cachedSqliteModulePromise;
  } catch (error) {
    cachedSqliteModulePromise = null;
    throw error;
  }
}

/**
 * Normalizes a database filename into an absolute OPFS path starting with `/`.
 * 데이터베이스 파일 이름을 `/`로 시작하는 절대 OPFS 경로로 정규화한다.
 *
 * @param filename - Raw database filename. 원본 데이터베이스 파일 이름.
 * @returns Normalized OPFS path such as `"/risuai-local.sqlite3"`. `"/risuai-local.sqlite3"` 형식의 정규화된 OPFS 경로.
 */
function normalizeOpfsDbPath(filename: string): string {
  const stripped = filename.trim().replace(/^\/+/, "");
  return `/${stripped || DEFAULT_WEB_SQLITE_FILENAME}`;
}

/**
 * Returns the `OpfsDb` constructor when the SQLite WASM module exposes it.
 * SQLite WASM 모듈이 `OpfsDb` 생성자를 노출하는 경우 반환한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @returns `OpfsDb` constructor or `undefined`. `OpfsDb` 생성자 또는 `undefined`.
 */
export function readOpfsDbConstructor(
  sqlite3: WebSqliteModule,
): Sqlite3Static["oo1"]["OpfsDb"] | undefined {
  if (!Object.hasOwn(sqlite3.oo1, "OpfsDb")) return undefined;
  return typeof sqlite3.oo1.OpfsDb === "function"
    ? sqlite3.oo1.OpfsDb
    : undefined;
}

/**
 * Runs `PRAGMA quick_check` on a newly created, unmarked, or migrated SAH pool
 * database and throws if SQLite reports integrity errors.
 * 새로 생성되었거나 마커가 없거나 마이그레이션된 SAH 풀 데이터베이스에서
 * `PRAGMA quick_check`를 실행하고 무결성 오류가 보고되면 예외를 던진다.
 *
 * @param db - Opened SQLite WASM database handle. 열린 SQLite WASM 데이터베이스 핸들.
 */
export function validateDatabaseFile(db: SqliteWasmDatabase): void {
  const rows: Record<string, SqlValue>[] = [];
  db.exec({ sql: "PRAGMA quick_check", rowMode: "object", resultRows: rows });
  const firstRow = rows.at(0);
  const firstValue = firstRow ? Object.values(firstRow).at(0) : undefined;
  const quickCheck =
    typeof firstValue === "string" ? firstValue : typeof firstValue;
  if (quickCheck !== "ok") {
    throw new Error(
      `SQLite quick_check failed after SAH migration: ${quickCheck}`,
    );
  }
}

/**
 * Safely pauses a SAH pool VFS if it is currently active, suppressing cleanup
 * errors so the original caller error is preserved.
 * SAH 풀 VFS가 활성 상태이면 안전하게 일시 중지하고, 원래 오류를 보존하기 위해
 * 정리 중 발생하는 오류는 무시한다.
 *
 * @param pool - SAH pool handle to pause. 일시 중지할 SAH 풀 핸들.
 */
export function pausePoolQuietly(pool: WebSahPoolUtil | null): void {
  if (!pool) return;
  try {
    if (!pool.isPaused()) pool.pauseVfs();
  } catch {
    // Ignore VFS pause errors during cleanup.
  }
}

/**
 * Acquires and reserves capacity in the `opfs-sahpool` VFS, unpausing it if
 * previously paused within the same worker.
 * `opfs-sahpool` VFS를 획득하고 용량을 예약하며, 같은 워커에서 이전에 일시 중지된
 * 상태라면 재개한다.
 *
 * @param installOpfsSAHPoolVfs - SAH pool installer from SQLite WASM. SQLite WASM의 SAH 풀 설치 함수.
 * @returns Active {@link WebSahPoolUtil} handle. 활성 {@link WebSahPoolUtil} 핸들.
 */
async function acquirePool(
  installOpfsSAHPoolVfs: NonNullable<WebSqliteModule["installOpfsSAHPoolVfs"]>,
): Promise<WebSahPoolUtil> {
  let pool: WebSahPoolUtil | null = null;
  try {
    pool = await installOpfsSAHPoolVfs({
      directory: SAH_POOL_DIRECTORY,
      initialCapacity: SAH_POOL_CAPACITY,
      preserveOnInitFailure: true,
      forceReinitIfPreviouslyFailed: true,
    });
    if (pool.isPaused()) {
      await pool.unpauseVfs();
    }
    await pool.reserveMinimumCapacity(SAH_POOL_CAPACITY);
    return pool;
  } catch (error) {
    pausePoolQuietly(pool);
    // Never fall back to the legacy OPFS database here. Once migration has
    // completed that copy is intentionally stale, so doing so in a second tab
    // could silently fork user data. SAH-pool lock failures must remain errors.
    throw new Error(
      `Failed to acquire SQLite SAH pool. Close other RisuAI tabs and retry. ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

/**
 * Opens an existing SAH pool database. Only unlinks and returns `null` for
 * recovery re-migration when the explicit in-progress migration marker proves
 * a previous import was interrupted mid-flight; never deletes a non-migrating
 * pool database on validation failure.
 * 기존 SAH 풀 데이터베이스를 연다. 진행 중 마이그레이션 마커로 이전 임포트가
 * 도중에 중단되었음이 명확히 확인된 경우에만 `unlink` 후 `null`을 반환해
 * 복구 마이그레이션을 수행하며, 일반 풀 데이터베이스는 검증 실패 시에도 절대 삭제하지 않는다.
 *
 * @param pool - Active SAH pool handle. 활성 SAH 풀 핸들.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Opened database handle, or `null` when interrupted migration recovery is required. 열린 데이터베이스 핸들, 중단된 마이그레이션 복구가 필요하면 `null`.
 */
async function tryOpenExisting(
  pool: WebSahPoolUtil,
  dbPath: string,
  env: WebOpfsEnvironment,
): Promise<SqliteWasmDatabase | null> {
  const migrationInProgress = env.sahMigrationInProgressExists
    ? await env.sahMigrationInProgressExists()
    : false;
  if (migrationInProgress && (await env.opfsRootFileExists(dbPath))) {
    pool.unlink(dbPath);
    return null;
  }

  const hasMarker = env.sahMigrationMarkerExists
    ? await env.sahMigrationMarkerExists()
    : true;
  if (hasMarker) {
    return new pool.OpfsSAHPoolDb(dbPath);
  }

  let existing: SqliteWasmDatabase | null = null;
  try {
    existing = new pool.OpfsSAHPoolDb(dbPath);
    validateDatabaseFile(existing);
    await writeMarkerBestEffort(env, dbPath);
    return existing;
  } catch (error) {
    try {
      existing?.close();
    } catch {
      // Ignore cleanup failures before rethrowing.
    }
    throw error;
  }
}

/**
 * Creates a brand-new database inside the SAH pool, validates it, and records
 * the migration completion marker.
 * SAH 풀 내부에 새 데이터베이스를 생성하고 검증한 뒤 완료 마커를 기록한다.
 *
 * @param pool - Active SAH pool handle. 활성 SAH 풀 핸들.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Newly created database handle. 새로 생성된 데이터베이스 핸들.
 */
async function createFresh(
  pool: WebSahPoolUtil,
  dbPath: string,
  env: WebOpfsEnvironment,
): Promise<SqliteWasmDatabase> {
  const fresh = new pool.OpfsSAHPoolDb(dbPath);
  try {
    validateDatabaseFile(fresh);
  } catch (error) {
    fresh.close();
    pool.unlink(dbPath);
    throw error;
  }
  await writeMarkerBestEffort(env, dbPath);
  return fresh;
}

/**
 * Coordinates opening, migrating, or creating a database inside `opfs-sahpool`.
 * `opfs-sahpool` 내부에서 데이터베이스 열기, 마이그레이션 또는 생성을 조율한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @param installOpfsSAHPoolVfs - SAH pool installer. SAH 풀 설치 함수.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Opened SAH pool database metadata. 열린 SAH 풀 데이터베이스 메타데이터.
 */
async function openInPool(
  sqlite3: WebSqliteModule,
  installOpfsSAHPoolVfs: NonNullable<WebSqliteModule["installOpfsSAHPoolVfs"]>,
  dbPath: string,
  env: WebOpfsEnvironment,
): Promise<OpenedWebDatabase> {
  const pool = await acquirePool(installOpfsSAHPoolVfs);
  try {
    if (pool.getFileNames().includes(dbPath)) {
      const existing = await tryOpenExisting(pool, dbPath, env);
      if (existing) {
        return { db: existing, vfs: "opfs-sahpool", sahPool: pool };
      }
    }

    const db = (await env.opfsRootFileExists(dbPath))
      ? await migrateLegacyDatabase(sqlite3, pool, dbPath, env)
      : await createFresh(pool, dbPath, env);
    return { db, vfs: "opfs-sahpool", sahPool: pool };
  } catch (error) {
    pausePoolQuietly(pool);
    throw error;
  }
}

/**
 * Opens the persistent Web SQLite database using `opfs-sahpool` when supported,
 * migrating any legacy OPFS root file on first run, falling back to legacy
 * `OpfsDb` when SAH pool is unavailable, and refusing silent `:memory:` fallback
 * unless explicitly opted in for tests.
 * 지원되는 경우 `opfs-sahpool`로 영구 웹 SQLite 데이터베이스를 열고(최초 실행 시
 * 레거시 OPFS 파일 마이그레이션 포함), SAH 풀을 사용할 수 없으면 레거시 `OpfsDb`로
 * 폴백하며, 테스트용으로 명시적으로 허용되지 않은 한 조용한 `:memory:` 폴백을 거부한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @param filename - Requested database filename or `":memory:"`. 요청된 데이터베이스 파일 이름 또는 `":memory:"`.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Opened database handle, active VFS kind, and optional SAH pool handle. 열린 데이터베이스 핸들, 활성 VFS 종류, 선택적 SAH 풀 핸들.
 */
export async function openWebDatabase(
  sqlite3: WebSqliteModule,
  filename: string,
  env: WebOpfsEnvironment,
): Promise<OpenedWebDatabase> {
  if (filename.trim() === ":memory:") {
    return {
      db: new sqlite3.oo1.DB(":memory:", "ct"),
      vfs: "memory",
      sahPool: null,
    };
  }

  const dbPath = normalizeOpfsDbPath(filename);

  if (
    typeof sqlite3.installOpfsSAHPoolVfs === "function" &&
    env.hasSyncAccessHandleSupport()
  ) {
    return openInPool(sqlite3, sqlite3.installOpfsSAHPoolVfs, dbPath, env);
  }

  const OpfsDb = readOpfsDbConstructor(sqlite3);
  if (OpfsDb) {
    return { db: new OpfsDb(dbPath), vfs: "opfs", sahPool: null };
  }

  const allowMemoryFallback = env.allowMemoryFallback
    ? env.allowMemoryFallback()
    : defaultAllowMemoryFallback();
  if (!allowMemoryFallback) {
    throw new Error(
      "OPFS is unavailable (requires HTTPS or localhost inside a Dedicated Web Worker). Refusing to fall back to in-memory SQLite.",
    );
  }

  console.warn(
    "[SqliteWeb] OPFS is unavailable; falling back to in-memory SQLite because VITE_ALLOW_WASM_MEMORY_FALLBACK is enabled — data will not persist across reloads.",
  );
  return {
    db: new sqlite3.oo1.DB(":memory:", "ct"),
    vfs: "memory",
    sahPool: null,
  };
}
