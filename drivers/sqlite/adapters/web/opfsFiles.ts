import { z } from "zod";

/**
 * Marker file written to OPFS root after a database is initialized or migrated
 * into the SAH pool.
 * 데이터베이스가 SAH 풀에 초기화되거나 마이그레이션된 뒤 OPFS 루트에 기록되는 마커 파일.
 */
export const SAH_POOL_MARKER = ".risuai-sahpool-v1-migrated";

/**
 * Temporary marker written to OPFS root while a legacy-to-SAH migration is in
 * progress, so an interrupted import can be positively identified on the next
 * launch without ever deleting a non-migrating database.
 * 레거시에서 SAH 풀로 마이그레이션이 진행 중일 때 OPFS 루트에 기록되는 임시 마커.
 * 다음 실행 시 중단된 임포트만 정확히 판별하여 일반 데이터베이스가 삭제되는 일을 막는다.
 */
export const SAH_POOL_MIGRATING_MARKER = ".risuai-sahpool-v1-migrating";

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
 * Async chunk callback accepted by `SAHPoolUtil.importDb` for streaming imports.
 * 스트리밍 임포트를 위해 `SAHPoolUtil.importDb`가 받는 비동기 청크 콜백.
 */
export type LegacyMigrationChunkReader = () => Promise<
  Uint8Array | ArrayBuffer | undefined
>;

/**
 * OPFS host environment hooks used by the web SQLite adapter. Injectable for testing.
 * 웹 SQLite 어댑터가 사용하는 OPFS 호스트 환경 훅. 테스트를 위해 주입할 수 있다.
 */
export interface WebOpfsEnvironment {
  readonly hasSyncAccessHandleSupport: () => boolean;
  readonly opfsRootFileExists: (dbPath: string) => Promise<boolean>;
  readonly sahMigrationMarkerExists?: () => Promise<boolean>;
  readonly sahMigrationInProgressExists?: () => Promise<boolean>;
  readonly writeSahMigrationInProgressMarker?: (dbPath: string) => Promise<void>;
  readonly clearSahMigrationInProgressMarker?: () => Promise<void>;
  readonly readOpfsRootFileChunks?: (
    dbPath: string,
    chunkBytes: number,
  ) => Promise<LegacyMigrationChunkReader | null>;
  readonly writeSahMigrationMarker: (dbPath: string) => Promise<void>;
  readonly allowMemoryFallback?: () => boolean;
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
 * Checks whether the current runtime exposes OPFS and Worker-only
 * `FileSystemFileHandle.prototype.createSyncAccessHandle`.
 * 현재 런타임이 OPFS와 워커 전용 `FileSystemFileHandle.prototype.createSyncAccessHandle`을
 * 지원하는지 확인한다.
 *
 * @returns `true` when OPFS SyncAccessHandle APIs are available. OPFS SyncAccessHandle API를 사용할 수 있으면 `true`.
 */
function hasSyncAccessHandleSupport(): boolean {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return false;
  if (typeof FileSystemFileHandle === "undefined") return false;
  return "createSyncAccessHandle" in FileSystemFileHandle.prototype;
}

/**
 * Checks whether a legacy SQLite database file exists in OPFS.
 * OPFS에 레거시 SQLite 데이터베이스 파일이 존재하는지 확인한다.
 *
 * @param dbPath - Normalized OPFS path. 정규화된 OPFS 경로.
 * @returns `true` if the file exists in OPFS. OPFS에 파일이 존재하면 `true`.
 */
async function opfsRootFileExists(dbPath: string): Promise<boolean> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return false;
  const root = await storage.getDirectory();
  return (await openOpfsFileHandle(root, dbPath)) !== null;
}

/**
 * Checks whether the SAH pool migration completion marker exists in OPFS root.
 * OPFS 루트에 SAH 풀 마이그레이션 완료 마커가 존재하는지 확인한다.
 *
 * @returns `true` if `SAH_POOL_MARKER` exists. `SAH_POOL_MARKER`가 존재하면 `true`.
 */
async function sahMigrationMarkerExists(): Promise<boolean> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return false;
  const root = await storage.getDirectory();
  return (await openOpfsFileHandle(root, SAH_POOL_MARKER)) !== null;
}

/**
 * Checks whether an in-progress SAH migration marker exists in OPFS root.
 * OPFS 루트에 진행 중 SAH 마이그레이션 마커가 존재하는지 확인한다.
 *
 * @returns `true` if `SAH_POOL_MIGRATING_MARKER` exists. `SAH_POOL_MIGRATING_MARKER`가 존재하면 `true`.
 */
async function sahMigrationInProgressExists(): Promise<boolean> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return false;
  const root = await storage.getDirectory();
  return (await openOpfsFileHandle(root, SAH_POOL_MIGRATING_MARKER)) !== null;
}

/**
 * Writes the temporary in-progress SAH migration marker to OPFS root.
 * 진행 중 SAH 마이그레이션 임시 마커를 OPFS 루트에 기록한다.
 *
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 */
async function writeSahMigrationInProgressMarker(
  dbPath: string,
): Promise<void> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return;
  const root = await storage.getDirectory();
  const handle = await root.getFileHandle(SAH_POOL_MIGRATING_MARKER, {
    create: true,
  });
  const writable = await handle.createWritable();
  try {
    await writable.write(
      JSON.stringify({
        database: dbPath,
        startedAt: new Date().toISOString(),
      }),
    );
  } finally {
    await writable.close();
  }
}

/**
 * Removes the temporary in-progress SAH migration marker from OPFS root.
 * 진행 중 SAH 마이그레이션 임시 마커를 OPFS 루트에서 제거한다.
 */
async function clearSahMigrationInProgressMarker(): Promise<void> {
  const storage = readStorageManager();
  if (!storage || typeof storage.getDirectory !== "function") return;
  const root = await storage.getDirectory();
  try {
    await root.removeEntry(SAH_POOL_MIGRATING_MARKER);
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") return;
    throw error;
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
 * @returns Async chunk reader, or `null` if unavailable or empty. 비동기 청크 리더, 없거나 비어 있으면 `null`.
 */
async function readOpfsRootFileChunks(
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
 * Writes the SAH pool migration marker file to the OPFS root directory.
 * SAH 풀 마이그레이션 마커 파일을 OPFS 루트 디렉토리에 기록한다.
 *
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 */
async function writeSahMigrationMarker(dbPath: string): Promise<void> {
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
 * Reads `VITE_ALLOW_WASM_MEMORY_FALLBACK` (or `RISU_ALLOW_WASM_MEMORY_FALLBACK`)
 * from `import.meta.env` / `process.env` to determine whether tests explicitly
 * allow falling back to an ephemeral in-memory database when OPFS is absent.
 * `import.meta.env` 또는 `process.env`에서 `VITE_ALLOW_WASM_MEMORY_FALLBACK`
 * (또는 `RISU_ALLOW_WASM_MEMORY_FALLBACK`)을 읽어 OPFS가 없을 때 테스트용
 * 인메모리 DB 폴백이 명시적으로 허용되었는지 확인한다.
 *
 * @returns `true` only when explicitly opted in via environment variable. 환경 변수로 명시적으로 허용된 경우에만 `true`.
 */
export function defaultAllowMemoryFallback(): boolean {
  // Reference `import.meta.env` directly so Vite statically inlines build-time
  // `VITE_*` flags instead of leaving bare `import.meta` untouched.
  const metaParsed = importMetaEnvSchema.safeParse({ env: import.meta.env });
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

/**
 * Best-effort wrapper around writing the SAH migration marker file.
 * SAH 마이그레이션 마커 파일 기록을 최선형(best-effort)으로 수행한다.
 *
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 */
export async function writeMarkerBestEffort(
  env: WebOpfsEnvironment,
  dbPath: string,
): Promise<void> {
  try {
    await env.writeSahMigrationMarker(dbPath);
  } catch (error) {
    console.warn("[SqliteWeb] Failed to write SAH migration marker:", error);
  }
}

/**
 * Best-effort wrapper around writing the in-progress migration marker.
 * 진행 중 마이그레이션 마커 기록을 최선형(best-effort)으로 수행한다.
 *
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 * @param dbPath - Normalized OPFS database path. 정규화된 OPFS 데이터베이스 경로.
 */
export async function writeMigratingMarkerBestEffort(
  env: WebOpfsEnvironment,
  dbPath: string,
): Promise<void> {
  if (!env.writeSahMigrationInProgressMarker) return;
  try {
    await env.writeSahMigrationInProgressMarker(dbPath);
  } catch (error) {
    console.warn(
      "[SqliteWeb] Failed to write SAH migration in-progress marker:",
      error,
    );
  }
}

/**
 * Best-effort wrapper around clearing the in-progress migration marker.
 * 진행 중 마이그레이션 마커 제거를 최선형(best-effort)으로 수행한다.
 *
 * @param env - OPFS host environment hooks. OPFS 호스트 환경 훅.
 */
export async function clearMigratingMarkerBestEffort(
  env: WebOpfsEnvironment,
): Promise<void> {
  if (!env.clearSahMigrationInProgressMarker) return;
  try {
    await env.clearSahMigrationInProgressMarker();
  } catch (error) {
    console.warn(
      "[SqliteWeb] Failed to clear SAH migration in-progress marker:",
      error,
    );
  }
}

export const defaultOpfsEnvironment: WebOpfsEnvironment = {
  hasSyncAccessHandleSupport,
  opfsRootFileExists,
  sahMigrationMarkerExists,
  sahMigrationInProgressExists,
  writeSahMigrationInProgressMarker,
  clearSahMigrationInProgressMarker,
  readOpfsRootFileChunks,
  writeSahMigrationMarker,
  allowMemoryFallback: defaultAllowMemoryFallback,
};
