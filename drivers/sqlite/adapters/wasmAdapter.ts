//TODO Files requiring code review
import { z } from "zod";
import type { SqlBindValue } from "../../common/sqlDialect.ts";
import type {
  Database as SqliteWasmDatabase,
  SAHPoolUtil,
  SqlValue,
  Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import {
  SqliteWriteQueue,
  copyRows,
  type ISqliteExecutor,
  type SqliteRow,
  type SqliteRunResult,
} from "./executor.ts";

/**
 * Default SQLite database filename inside OPFS.
 * OPFS 내부의 기본 SQLite 데이터베이스 파일 이름.
 */
export const DEFAULT_WASM_SQLITE_FILENAME = "risuai-local.sqlite3";

/**
 * OPFS directory name used by the `opfs-sahpool` VFS. Must remain identical to
 * the `b7870` path so existing browser databases are opened in place.
 * `opfs-sahpool` VFS가 사용하는 OPFS 디렉토리 이름. 기존 브라우저 데이터베이스를
 * 제자리에서 열 수 있도록 `b7870` 경로와 동일하게 유지해야 한다.
 */
export const SAH_POOL_DIRECTORY = "/.risuai-sahpool-v1";

/**
 * Marker file written to OPFS root after a database is initialized or migrated
 * into the SAH pool.
 * 데이터베이스가 SAH 풀에 초기화되거나 마이그레이션된 뒤 OPFS 루트에 기록되는 마커 파일.
 */
export const SAH_POOL_MARKER = ".risuai-sahpool-v1-migrated";

/**
 * Minimum number of SyncAccessHandle slots reserved in the SAH pool.
 * SAH 풀에 예약할 SyncAccessHandle 슬롯의 최소 개수.
 */
export const SAH_POOL_CAPACITY = 8;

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
 * Narrow structural subset of `SAHPoolUtil` required by the WASM adapter.
 * WASM 어댑터가 필요로 하는 `SAHPoolUtil`의 최소 구조적 부분집합.
 */
export type WasmSahPoolUtil = Pick<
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
 * required by the WASM adapter.
 * WASM 어댑터가 필요로 하는 `@sqlite.org/sqlite-wasm` 초기화 모듈의 최소 구조적 부분집합.
 */
export interface WasmSqliteModule {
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
  }) => Promise<WasmSahPoolUtil>;
}

/**
 * Async chunk callback accepted by `SAHPoolUtil.importDb` for streaming imports.
 * 스트리밍 임포트를 위해 `SAHPoolUtil.importDb`가 받는 비동기 청크 콜백.
 */
export type LegacyMigrationChunkReader = () => Promise<
  Uint8Array | ArrayBuffer | undefined
>;

/**
 * OPFS host environment hooks used by the WASM adapter. Injectable for testing.
 * WASM 어댑터가 사용하는 OPFS 호스트 환경 훅. 테스트를 위해 주입할 수 있다.
 */
export interface WasmOpfsEnvironment {
  readonly hasSyncAccessHandleSupport: () => boolean;
  readonly opfsRootFileExists: (dbPath: string) => Promise<boolean>;
  readonly sahMigrationMarkerExists?: () => Promise<boolean>;
  readonly readOpfsRootFileChunks?: (
    dbPath: string,
    chunkBytes: number,
  ) => Promise<LegacyMigrationChunkReader | null>;
  readonly writeSahMigrationMarker: (dbPath: string) => Promise<void>;
  readonly allowMemoryFallback?: () => boolean;
}

type WasmVfsKind = "opfs-sahpool" | "opfs" | "memory";

interface OpenedWasmDatabase {
  readonly db: SqliteWasmDatabase;
  readonly vfs: WasmVfsKind;
  readonly sahPool: WasmSahPoolUtil | null;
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
  return `/${stripped || DEFAULT_WASM_SQLITE_FILENAME}`;
}

/**
 * Returns the browser `StorageManager` when `navigator` is defined.
 * `navigator`가 정의되어 있을 때 브라우저의 `StorageManager`를 반환한다.
 *
 * @returns Optional `StorageManager`. 선택적 `StorageManager`.
 */
function readStorageManager(): Partial<StorageManager> | undefined {
  if (typeof navigator === "undefined") return undefined;
  return navigator.storage;
}

/**
 * Checks whether the current runtime exposes OPFS and Worker-only
 * `FileSystemFileHandle.prototype.createSyncAccessHandle`.
 * 현재 런타임이 OPFS와 워커 전용 `FileSystemFileHandle.prototype.createSyncAccessHandle`을
 * 지원하는지 확인한다.
 *
 * @returns `true` when OPFS SyncAccessHandle APIs are available. OPFS SyncAccessHandle API를 사용할 수 있으면 `true`.
 */
function defaultHasSyncAccessHandleSupport(): boolean {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return false;
  if (typeof FileSystemFileHandle === "undefined") return false;
  return "createSyncAccessHandle" in FileSystemFileHandle.prototype;
}

/**
 * Narrow structural subset of `FileSystemFileHandle` needed to read an OPFS
 * file in chunks.
 * OPFS 파일을 청크 단위로 읽기 위해 필요한 `FileSystemFileHandle`의 최소 구조적 부분집합.
 */
export interface OpfsFileLike {
  getFile(): Promise<Blob>;
}

/**
 * Narrow structural subset of `FileSystemDirectoryHandle` used to traverse
 * nested OPFS paths without requiring a browser global.
 * 브라우저 전역 없이 중첩 OPFS 경로를 순회하기 위한 `FileSystemDirectoryHandle`의
 * 최소 구조적 부분집합.
 */
export interface OpfsDirectoryLike {
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<OpfsDirectoryLike>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<OpfsFileLike>;
}

/**
 * Traverses parent directory components in OPFS and opens the final file
 * handle without creating missing entries. Returns `null` when any parent
 * directory or the target file does not exist.
 * OPFS의 상위 디렉토리 구성 요소를 순회하며 없는 항목을 생성하지 않고 최종 파일
 * 핸들을 연다. 상위 디렉토리나 대상 파일이 없으면 `null`을 반환한다.
 *
 * @param root - OPFS root directory handle. OPFS 루트 디렉토리 핸들.
 * @param dbPath - Normalized OPFS path (e.g. `"/folder/risuai-local.sqlite3"`). 정규화된 OPFS 경로.
 * @returns Matching file handle or `null`. 일치하는 파일 핸들 또는 `null`.
 */
export async function openOpfsFileHandle(
  root: OpfsDirectoryLike,
  dbPath: string,
): Promise<OpfsFileLike | null> {
  const parts = dbPath
    .replace(/^\/+/, "")
    .split("/")
    .filter((segment) => segment.length > 0);
  if (parts.length === 0) return null;

  try {
    let dir: OpfsDirectoryLike = root;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    return await dir.getFileHandle(parts[parts.length - 1], { create: false });
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") {
      return null;
    }
    throw error;
  }
}

/**
 * Checks whether a legacy SQLite database file exists in OPFS, traversing
 * parent directory segments when `dbPath` contains subdirectories.
 * `dbPath`에 하위 디렉토리가 포함된 경우 상위 디렉토리 구성 요소를 순회하며
 * OPFS에 레거시 SQLite 데이터베이스 파일이 존재하는지 확인한다.
 *
 * @param dbPath - Normalized OPFS path. 정규화된 OPFS 경로.
 * @returns `true` if the file exists in OPFS. OPFS에 파일이 존재하면 `true`.
 */
async function defaultOpfsRootFileExists(dbPath: string): Promise<boolean> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return false;
  const root = await storage.getDirectory();
  return (await openOpfsFileHandle(root, dbPath)) !== null;
}

/**
 * Writes the SAH pool migration marker file to the OPFS root directory.
 * SAH 풀 마이그레이션 마커 파일을 OPFS 루트 디렉토리에 기록한다.
 *
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 */
async function defaultWriteSahMigrationMarker(dbPath: string): Promise<void> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return;
  const root = await storage.getDirectory();
  const handle = await root.getFileHandle(SAH_POOL_MARKER, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(
      JSON.stringify({
        vfs: "opfs-sahpool",
        database: dbPath,
        migratedAt: new Date().toISOString(),
      }),
    );
  } finally {
    await writable.close();
  }
}

/**
 * Opens a legacy OPFS database file as a sequential chunk reader so
 * `pool.importDb` can stream bytes in bounded memory without holding the full
 * database in RAM.
 * 전체 데이터베이스를 RAM에 올리지 않고 `pool.importDb`가 제한된 메모리로 바이트를
 * 스트리밍할 수 있도록 레거시 OPFS 데이터베이스 파일을 순차 청크 리더로 연다.
 *
 * @param dbPath - Normalized OPFS path. 정규화된 OPFS 경로.
 * @param chunkBytes - Maximum byte size per chunk. 청크당 최대 바이트 크기.
 * @returns Async chunk reader, or `null` if the file is unavailable or empty. 비동기 청크 리더, 파일이 없거나 비어 있으면 `null`.
 */
async function defaultReadOpfsRootFileChunks(
  dbPath: string,
  chunkBytes: number,
): Promise<LegacyMigrationChunkReader | null> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return null;
  const root = await storage.getDirectory();
  const handle = await openOpfsFileHandle(root, dbPath);
  if (!handle) return null;
  const file = await handle.getFile();
  if (file.size === 0) return null;
  let offset = 0;
  return async () => {
    if (offset >= file.size) return undefined;
    const end = Math.min(offset + chunkBytes, file.size);
    const slice = file.slice(offset, end);
    offset = end;
    return slice.arrayBuffer();
  };
}

/**
 * Checks whether the SAH pool migration completion marker exists in OPFS root.
 * OPFS 루트에 SAH 풀 마이그레이션 완료 마커가 존재하는지 확인한다.
 *
 * @returns `true` if `SAH_POOL_MARKER` exists. `SAH_POOL_MARKER`가 존재하면 `true`.
 */
async function defaultSahMigrationMarkerExists(): Promise<boolean> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return false;
  const root = await storage.getDirectory();
  return (await openOpfsFileHandle(root, SAH_POOL_MARKER)) !== null;
}

const allowMemoryFallbackEnvSchema = z.object({
  VITE_ALLOW_WASM_MEMORY_FALLBACK: z.string().optional(),
  RISU_ALLOW_WASM_MEMORY_FALLBACK: z.string().optional(),
});

const importMetaEnvSchema = z.object({
  env: allowMemoryFallbackEnvSchema.optional(),
});

/**
 * Checks whether an environment flag string is truthy (`"1"` or `"true"`).
 * 환경 변수 플래그 문자열이 참 값(`"1"` 또는 `"true"`)인지 확인한다.
 *
 * @param value - Raw environment variable value. 원본 환경 변수 값.
 * @returns `true` when explicitly enabled. 명시적으로 활성화된 경우 `true`.
 */
function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

/**
 * Reads `VITE_ALLOW_WASM_MEMORY_FALLBACK` (or `RISU_ALLOW_WASM_MEMORY_FALLBACK`)
 * from `import.meta.env` / `process.env` to determine whether tests explicitly
 * allow falling back to an ephemeral in-memory database when OPFS is absent.
 * `import.meta.env` 또는 `process.env`에서 `VITE_ALLOW_WASM_MEMORY_FALLBACK`
 * (또는 `RISU_ALLOW_WASM_MEMORY_FALLBACK`)을 읽어 OPFS가 없을 때 테스트용
 * 인메모리 DB 폴백이 명시적으로 허용되었는지 확인한다.
 *
 * @returns `true` only when explicitly opted in via environment variable. 환경 변수로 명시적으로 허용된 경우에만 `true`.
 */
function defaultAllowMemoryFallback(): boolean {
  const metaParsed = importMetaEnvSchema.safeParse(import.meta);
  if (metaParsed.success) {
    const env = metaParsed.data.env;
    if (
      isTruthyEnvFlag(env?.VITE_ALLOW_WASM_MEMORY_FALLBACK) ||
      isTruthyEnvFlag(env?.RISU_ALLOW_WASM_MEMORY_FALLBACK)
    ) {
      return true;
    }
  }
  if (typeof process !== "undefined") {
    const procParsed = allowMemoryFallbackEnvSchema.safeParse(process.env);
    if (procParsed.success) {
      return (
        isTruthyEnvFlag(procParsed.data.VITE_ALLOW_WASM_MEMORY_FALLBACK) ||
        isTruthyEnvFlag(procParsed.data.RISU_ALLOW_WASM_MEMORY_FALLBACK)
      );
    }
  }
  return false;
}

const defaultOpfsEnvironment: WasmOpfsEnvironment = {
  hasSyncAccessHandleSupport: defaultHasSyncAccessHandleSupport,
  opfsRootFileExists: defaultOpfsRootFileExists,
  sahMigrationMarkerExists: defaultSahMigrationMarkerExists,
  readOpfsRootFileChunks: defaultReadOpfsRootFileChunks,
  writeSahMigrationMarker: defaultWriteSahMigrationMarker,
  allowMemoryFallback: defaultAllowMemoryFallback,
};

/**
 * Returns the `OpfsDb` constructor when the SQLite WASM module exposes it.
 * SQLite WASM 모듈이 `OpfsDb` 생성자를 노출하는 경우 반환한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @returns `OpfsDb` constructor or `undefined`. `OpfsDb` 생성자 또는 `undefined`.
 */
function readOpfsDbConstructor(
  sqlite3: WasmSqliteModule,
): Sqlite3Static["oo1"]["OpfsDb"] | undefined {
  if (!Object.hasOwn(sqlite3.oo1, "OpfsDb")) return undefined;
  return typeof sqlite3.oo1.OpfsDb === "function"
    ? sqlite3.oo1.OpfsDb
    : undefined;
}

/**
 * Runs `PRAGMA quick_check` on a newly created or migrated SAH pool database
 * and throws if SQLite reports integrity errors.
 * 새로 생성되거나 마이그레이션된 SAH 풀 데이터베이스에서 `PRAGMA quick_check`를
 * 실행하고 무결성 오류가 보고되면 예외를 던진다.
 *
 * @param db - Opened SQLite WASM database handle. 열린 SQLite WASM 데이터베이스 핸들.
 */
function validateDatabaseFile(db: SqliteWasmDatabase): void {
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
function pauseSahPoolQuietly(pool: WasmSahPoolUtil | null): void {
  if (!pool) return;
  try {
    if (!pool.isPaused()) pool.pauseVfs();
  } catch {
    // Ignore VFS pause errors during cleanup.
  }
}

/**
 * Best-effort wrapper around writing the SAH migration marker file.
 * SAH 마이그레이션 마커 파일 기록을 최선형(best-effort)으로 수행한다.
 *
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 */
async function writeSahMigrationMarkerBestEffort(
  env: WasmOpfsEnvironment,
  dbPath: string,
): Promise<void> {
  try {
    await env.writeSahMigrationMarker(dbPath);
  } catch (error) {
    console.warn("[SqliteWasm] Failed to write SAH migration marker:", error);
  }
}

/**
 * Acquires and reserves capacity in the `opfs-sahpool` VFS, unpausing it if
 * previously paused within the same worker.
 * `opfs-sahpool` VFS를 획득하고 용량을 예약하며, 같은 워커에서 이전에 일시 중지된
 * 상태라면 재개한다.
 *
 * @param installOpfsSAHPoolVfs - SAH pool installer from SQLite WASM. SQLite WASM의 SAH 풀 설치 함수.
 * @returns Active {@link WasmSahPoolUtil} handle. 활성 {@link WasmSahPoolUtil} 핸들.
 */
async function acquireSahPool(
  installOpfsSAHPoolVfs: NonNullable<WasmSqliteModule["installOpfsSAHPoolVfs"]>,
): Promise<WasmSahPoolUtil> {
  let pool: WasmSahPoolUtil | null = null;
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
    pauseSahPoolQuietly(pool);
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
  sqlite3: WasmSqliteModule,
  OpfsDb: NonNullable<WasmSqliteModule["oo1"]["OpfsDb"]>,
  dbPath: string,
  env: WasmOpfsEnvironment,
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
async function migrateLegacyOpfsToSahPool(
  sqlite3: WasmSqliteModule,
  pool: WasmSahPoolUtil,
  dbPath: string,
  env: WasmOpfsEnvironment,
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
    await writeSahMigrationMarkerBestEffort(env, dbPath);
    return migrated;
  } catch (error) {
    pool.unlink(dbPath);
    throw new Error(
      `Failed to migrate browser SQLite database to SAH pool: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

/**
 * Opens an existing SAH pool database, validating it if the migration
 * completion marker is absent and re-migrating from an intact legacy OPFS file
 * if a crash left a partial/corrupted pool file behind.
 * 기존 SAH 풀 데이터베이스를 연다. 마이그레이션 완료 마커가 없으면 무결성을
 * 검증하고, 크래시로 인해 불완전하거나 손상된 풀 파일이 남은 경우 손상되지 않은
 * 레거시 OPFS 파일에서 다시 마이그레이션한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @param pool - Active SAH pool handle. 활성 SAH 풀 핸들.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Opened and verified SAH pool database handle. 열리고 검증된 SAH 풀 데이터베이스 핸들.
 */
async function openExistingSahPoolDatabase(
  sqlite3: WasmSqliteModule,
  pool: WasmSahPoolUtil,
  dbPath: string,
  env: WasmOpfsEnvironment,
): Promise<SqliteWasmDatabase> {
  const hasMarker = env.sahMigrationMarkerExists
    ? await env.sahMigrationMarkerExists()
    : true;
  if (hasMarker) {
    // Completed SAH databases are validated by schema checks during init.
    // Avoid running a full quick_check on every normal startup.
    return new pool.OpfsSAHPoolDb(dbPath);
  }

  let existing: SqliteWasmDatabase | null = null;
  try {
    existing = new pool.OpfsSAHPoolDb(dbPath);
    validateDatabaseFile(existing);
    await writeSahMigrationMarkerBestEffort(env, dbPath);
    return existing;
  } catch (error) {
    try {
      existing?.close();
    } catch {
      // Ignore cleanup failures before recovery or rethrow.
    }
    if (await env.opfsRootFileExists(dbPath)) {
      pool.unlink(dbPath);
      return migrateLegacyOpfsToSahPool(sqlite3, pool, dbPath, env);
    }
    throw error;
  }
}

/**
 * Opens or migrates a database inside the acquired `opfs-sahpool` VFS.
 * 획득한 `opfs-sahpool` VFS 내부에서 데이터베이스를 열거나 마이그레이션한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @param installOpfsSAHPoolVfs - SAH pool installer. SAH 풀 설치 함수.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Opened SAH pool database metadata. 열린 SAH 풀 데이터베이스 메타데이터.
 */
async function openInSahPool(
  sqlite3: WasmSqliteModule,
  installOpfsSAHPoolVfs: NonNullable<WasmSqliteModule["installOpfsSAHPoolVfs"]>,
  dbPath: string,
  env: WasmOpfsEnvironment,
): Promise<OpenedWasmDatabase> {
  const pool = await acquireSahPool(installOpfsSAHPoolVfs);
  try {
    if (pool.getFileNames().includes(dbPath)) {
      const existing = await openExistingSahPoolDatabase(
        sqlite3,
        pool,
        dbPath,
        env,
      );
      return { db: existing, vfs: "opfs-sahpool", sahPool: pool };
    }

    if (await env.opfsRootFileExists(dbPath)) {
      const migrated = await migrateLegacyOpfsToSahPool(
        sqlite3,
        pool,
        dbPath,
        env,
      );
      return { db: migrated, vfs: "opfs-sahpool", sahPool: pool };
    }

    const fresh = new pool.OpfsSAHPoolDb(dbPath);
    try {
      validateDatabaseFile(fresh);
    } catch (error) {
      fresh.close();
      pool.unlink(dbPath);
      throw error;
    }
    await writeSahMigrationMarkerBestEffort(env, dbPath);
    return { db: fresh, vfs: "opfs-sahpool", sahPool: pool };
  } catch (error) {
    pauseSahPoolQuietly(pool);
    throw error;
  }
}

/**
 * Opens the persistent Web SQLite database using `opfs-sahpool` when supported,
 * migrating any legacy OPFS root file on first run, or falling back to legacy
 * `OpfsDb` / in-memory SQLite when SAH pool APIs are unavailable.
 * 지원되는 경우 `opfs-sahpool`로 영구 웹 SQLite 데이터베이스를 열고(최초 실행 시
 * 레거시 OPFS 루트 파일 마이그레이션 포함), SAH 풀 API를 사용할 수 없으면 레거시
 * `OpfsDb` 또는 인메모리 SQLite로 폴백한다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @param filename - Requested database filename or `":memory:"`. 요청된 데이터베이스 파일 이름 또는 `":memory:"`.
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @returns Opened database handle, active VFS kind, and optional SAH pool handle. 열린 데이터베이스 핸들, 활성 VFS 종류, 선택적 SAH 풀 핸들.
 */
async function openWasmDatabase(
  sqlite3: WasmSqliteModule,
  filename: string,
  env: WasmOpfsEnvironment,
): Promise<OpenedWasmDatabase> {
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
    return openInSahPool(sqlite3, sqlite3.installOpfsSAHPoolVfs, dbPath, env);
  }

  const OpfsDb = readOpfsDbConstructor(sqlite3);
  if (OpfsDb) {
    return {
      db: new OpfsDb(dbPath),
      vfs: "opfs",
      sahPool: null,
    };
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
    "[SqliteWasm] OPFS is unavailable; falling back to in-memory SQLite because VITE_ALLOW_WASM_MEMORY_FALLBACK is enabled — data will not persist across reloads.",
  );
  return {
    db: new sqlite3.oo1.DB(":memory:", "ct"),
    vfs: "memory",
    sahPool: null,
  };
}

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
 * Creates a Web SQLite executor from an already-initialized SQLite WASM module
 * and OPFS environment hooks. Exported for driver-specific unit tests.
 * 이미 초기화된 SQLite WASM 모듈과 OPFS 환경 훅으로부터 웹 SQLite 실행기를 생성한다.
 * 드라이버 전용 단위 테스트를 위해 내보낸다.
 *
 * @param sqlite3 - Initialized SQLite WASM module. 초기화된 SQLite WASM 모듈.
 * @param filename - Database file name inside OPFS (default `"risuai-local.sqlite3"`). OPFS 내부 데이터베이스 파일 이름(기본값 `"risuai-local.sqlite3"`).
 * @param env - Optional OPFS environment hooks. 선택적 OPFS 환경 훅.
 * @returns An initialized {@link ISqliteExecutor}. 초기화된 {@link ISqliteExecutor}.
 */
export async function createWasmSqliteExecutorFromModule(
  sqlite3: WasmSqliteModule,
  filename = DEFAULT_WASM_SQLITE_FILENAME,
  env: WasmOpfsEnvironment = defaultOpfsEnvironment,
): Promise<ISqliteExecutor> {
  const opened = await openWasmDatabase(sqlite3, filename, env);
  const { db, vfs, sahPool } = opened;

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
    pauseSahPoolQuietly(sahPool);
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
          pauseSahPoolQuietly(sahPool);
        }
      }),
  };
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
async function loadSqliteWasmModule(): Promise<Sqlite3Static> {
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
 * Creates a Web SQLite executor backed by `@sqlite.org/sqlite-wasm` using the
 * `opfs-sahpool` VFS (`/.risuai-sahpool-v1`) when available inside a Dedicated
 * Web Worker, migrating legacy OPFS root databases automatically, and falling
 * back to legacy OPFS or in-memory SQLite when SAH pool APIs are unavailable.
 * Dedicated Web Worker에서 사용 가능한 경우 `opfs-sahpool` VFS(`/.risuai-sahpool-v1`)를
 * 사용하는 `@sqlite.org/sqlite-wasm` 기반 웹 SQLite 실행기를 생성한다. 레거시 OPFS 루트
 * 데이터베이스를 자동 마이그레이션하며, SAH 풀 API를 사용할 수 없으면 레거시 OPFS 또는
 * 인메모리 SQLite로 폴백한다.
 *
 * @param filename - Database file name inside OPFS (default `"risuai-local.sqlite3"`). OPFS 내부 데이터베이스 파일 이름(기본값 `"risuai-local.sqlite3"`).
 * @returns An initialized {@link ISqliteExecutor}. 초기화된 {@link ISqliteExecutor}.
 */
export async function createWasmSqliteExecutor(
  filename = DEFAULT_WASM_SQLITE_FILENAME,
): Promise<ISqliteExecutor> {
  const sqlite3 = await loadSqliteWasmModule();
  return createWasmSqliteExecutorFromModule(sqlite3, filename);
}
