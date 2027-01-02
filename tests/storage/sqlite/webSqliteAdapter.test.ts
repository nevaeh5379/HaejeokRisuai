// @vitest-environment node

import sqlite3InitModule, {
  type Database as SqliteWasmDatabase,
  type Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import { beforeAll, describe, expect, test } from "vitest";
import {
  SAH_POOL_CAPACITY,
  SAH_POOL_DIRECTORY,
  createWebSqliteExecutor,
  defaultAllowMemoryFallback,
  openOpfsFileHandle,
  type OpfsDirectoryLike,
  type OpfsFileLike,
  type WebOpfsEnvironment,
  type WebSahPoolUtil,
  type WebSqliteModule,
} from "../../../drivers/sqlite/adapters/web/index.ts";
import { SQLITE_SCHEMA_SQL } from "../../../drivers/sqlite/schemaSql.ts";
import { createSqliteDriver } from "../../../drivers/sqlite/driver.ts";

let realSqlite3: Sqlite3Static;

beforeAll(async () => {
  realSqlite3 = await sqlite3InitModule();
});

/**
 * Exports a real SQLite WASM database seeded with the given SQL script into a
 * serialized SQLite file image.
 * 지정한 SQL 스크립트로 초기화된 실제 SQLite WASM 데이터베이스를 직렬화 바이트로 내보낸다.
 *
 * @param sqlite3 - Initialized real SQLite WASM module. 초기화된 실제 SQLite WASM 모듈.
 * @param seedSql - SQL statements to seed the database. 데이터베이스를 초기화할 SQL 문장.
 * @returns Serialized SQLite database bytes. 직렬화된 SQLite 데이터베이스 바이트.
 */
function createSeededSqliteBytes(
  sqlite3: Sqlite3Static,
  seedSql: string,
): Uint8Array {
  const db = new sqlite3.oo1.DB(":memory:", "ct");
  try {
    db.exec({ sql: seedSql });
    return new Uint8Array(sqlite3.capi.sqlite3_js_db_export(db));
  } finally {
    db.close();
  }
}

interface SahHarnessOptions {
  readonly sahFiles?: ReadonlyMap<string, Uint8Array>;
  readonly opfsRootFiles?: ReadonlyMap<string, Uint8Array>;
  readonly failInstallWith?: Error;
  readonly hasSyncAccessHandleSupport?: boolean;
  readonly exposeInstallOpfsSAHPoolVfs?: boolean;
  readonly exposeOpfsDb?: boolean;
  readonly streamOpfsChunkBytes?: number;
  readonly sahMarkerExists?: boolean;
  readonly sahMigrationInProgress?: boolean;
  readonly allowMemoryFallback?: boolean;
}

interface SahHarnessState {
  installCalls: Array<{
    directory?: string;
    initialCapacity?: number;
    preserveOnInitFailure?: boolean;
    forceReinitIfPreviouslyFailed?: boolean;
  }>;
  reserveCalls: number[];
  importCalls: string[];
  importChunkCounts: number[];
  exportCalls: number;
  unlinkCalls: string[];
  markerWrites: string[];
  migratingMarkerActive: boolean;
  opfsDbOpens: string[];
  pauseCalls: number;
  unpauseCalls: number;
  paused: boolean;
  readonly sahFiles: Map<string, Uint8Array>;
}

interface SahHarnessResult {
  readonly module: WebSqliteModule;
  readonly env: WebOpfsEnvironment;
  readonly state: SahHarnessState;
}

interface VirtualFilePersistenceOptions {
  readonly sqlite3: Sqlite3Static;
  readonly db: SqliteWasmDatabase;
  readonly store: Map<string, Uint8Array>;
  readonly filename: string;
  readonly createIfMissing: boolean;
}

/**
 * Hydrates a real SQLite WASM database from serialized bytes and persists
 * updates back into `store` when closed.
 * 실제 SQLite WASM 데이터베이스를 직렬화 바이트에서 복원하고 닫을 때
 * 변경 사항을 `store`에 다시 저장한다.
 *
 * @param opts - Virtual file persistence parameters. 가상 파일 영속화 매개변수.
 */
function attachVirtualFilePersistence(opts: VirtualFilePersistenceOptions): void {
  const { sqlite3, db, store, filename, createIfMissing } = opts;
  const existing = store.get(filename);
  if (existing) {
    const pointer = db.pointer;
    if (pointer === undefined) {
      db.close();
      throw new Error("SQLite WASM database pointer is unavailable.");
    }
    const wasmPtr = sqlite3.wasm.allocFromTypedArray(existing);
    const rc = sqlite3.capi.sqlite3_deserialize(
      pointer,
      "main",
      wasmPtr,
      existing.byteLength,
      existing.byteLength,
      sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE |
        sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE,
    );
    if (rc !== 0) {
      db.close();
      throw new Error(`sqlite3_deserialize failed with rc=${String(rc)}`);
    }
  } else if (createIfMissing) {
    store.set(filename, new Uint8Array(sqlite3.capi.sqlite3_js_db_export(db)));
  }

  const originalClose = db.close.bind(db);
  db.close = () => {
    try {
      if (!createIfMissing || store.has(filename)) {
        store.set(
          filename,
          new Uint8Array(sqlite3.capi.sqlite3_js_db_export(db)),
        );
      }
    } catch {
      // Ignore export errors if already closed.
    }
    originalClose();
  };
}

/**
 * Collects imported bytes from a buffer or chunked async/sync callback into a
 * single `Uint8Array`, recording how many chunks were streamed.
 * 버퍼 또는 청크 콜백에서 가져온 바이트를 하나의 `Uint8Array`로 수집하고
 * 스트리밍된 청크 수를 기록한다.
 *
 * @param data - Imported database payload or chunk callback. 가져온 데이터베이스 페이로드 또는 청크 콜백.
 * @returns Collected byte array and chunk count. 수집된 바이트 배열과 청크 수.
 */
async function collectImportedBytes(
  data: Parameters<WebSahPoolUtil["importDb"]>[1],
): Promise<{ bytes: Uint8Array; chunkCount: number }> {
  if (data instanceof Uint8Array) {
    return { bytes: new Uint8Array(data), chunkCount: 0 };
  }
  if (data instanceof ArrayBuffer) {
    return { bytes: new Uint8Array(data), chunkCount: 0 };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await data();
    if (next === undefined) break;
    const view =
      next instanceof Uint8Array ? next : new Uint8Array(next);
    chunks.push(view);
    total += view.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: merged, chunkCount: chunks.length };
}

/**
 * Builds a real-SQLite-backed `WebSahPoolUtil` for the test harness.
 * 테스트 하네스용 실제 SQLite 기반 `WebSahPoolUtil`을 생성한다.
 *
 * @param sqlite3 - Initialized real SQLite WASM module. 초기화된 실제 SQLite WASM 모듈.
 * @param sahFiles - Virtual SAH pool file map. 가상 SAH 풀 파일 맵.
 * @param state - Shared harness state. 공유 하네스 상태.
 * @returns Harness {@link WebSahPoolUtil}. 하네스 {@link WebSahPoolUtil}.
 */
function createHarnessSahPool(
  sqlite3: Sqlite3Static,
  sahFiles: Map<string, Uint8Array>,
  state: SahHarnessState,
): WebSahPoolUtil {
  class HarnessSahPoolDb extends sqlite3.oo1.DB {
    constructor(filename: string) {
      super(":memory:", "ct");
      attachVirtualFilePersistence({
        sqlite3,
        db: this,
        store: sahFiles,
        filename,
        createIfMissing: true,
      });
    }
  }

  const pool: WebSahPoolUtil = {
    OpfsSAHPoolDb: HarnessSahPoolDb,
    getFileNames: () => [...sahFiles.keys()],
    importDb: async (name, data) => {
      state.importCalls.push(name);
      const { bytes, chunkCount } = await collectImportedBytes(data);
      state.importChunkCounts.push(chunkCount);
      sahFiles.set(name, bytes);
      return bytes.byteLength;
    },
    reserveMinimumCapacity: (minimum) => {
      state.reserveCalls.push(minimum);
      return Promise.resolve(minimum);
    },
    unlink: (filename) => {
      state.unlinkCalls.push(filename);
      return sahFiles.delete(filename);
    },
    pauseVfs: () => {
      state.pauseCalls += 1;
      state.paused = true;
      return pool;
    },
    isPaused: () => state.paused,
    unpauseVfs: () => {
      state.unpauseCalls += 1;
      state.paused = false;
      return Promise.resolve(pool);
    },
  };
  return pool;
}

/**
 * Builds the `OpfsDb` constructor for the test harness.
 * 테스트 하네스용 `OpfsDb` 생성자를 생성한다.
 *
 * @param sqlite3 - Initialized real SQLite WASM module. 초기화된 실제 SQLite WASM 모듈.
 * @param opfsRootFiles - Virtual OPFS root file map. 가상 OPFS 루트 파일 맵.
 * @param state - Shared harness state. 공유 하네스 상태.
 * @returns Harness `OpfsDb` constructor. 하네스 `OpfsDb` 생성자.
 */
function createHarnessOpfsDbConstructor(
  sqlite3: Sqlite3Static,
  opfsRootFiles: Map<string, Uint8Array>,
  state: SahHarnessState,
): Sqlite3Static["oo1"]["OpfsDb"] {
  return class HarnessOpfsDb extends sqlite3.oo1.DB {
    constructor(filename: string) {
      state.opfsDbOpens.push(filename);
      super(":memory:", "ct");
      attachVirtualFilePersistence({
        sqlite3,
        db: this,
        store: opfsRootFiles,
        filename,
        createIfMissing: false,
      });
    }
  };
}

/**
 * Builds the OPFS environment hooks for the test harness.
 * 테스트 하네스용 OPFS 환경 훅을 생성한다.
 *
 * @param opfsRootFiles - Virtual OPFS root file map. 가상 OPFS 루트 파일 맵.
 * @param options - Harness options. 하네스 옵션.
 * @param state - Shared harness state. 공유 하네스 상태.
 * @returns Configured {@link WebOpfsEnvironment}. 구성된 {@link WebOpfsEnvironment}.
 */
function createHarnessOpfsEnv(
  opfsRootFiles: Map<string, Uint8Array>,
  options: SahHarnessOptions,
  state: SahHarnessState,
): WebOpfsEnvironment {
  return {
    hasSyncAccessHandleSupport: () =>
      options.hasSyncAccessHandleSupport ?? true,
    opfsRootFileExists: (dbPath) => Promise.resolve(opfsRootFiles.has(dbPath)),
    sahMigrationMarkerExists: () =>
      Promise.resolve(
        options.sahMarkerExists ?? state.markerWrites.length > 0,
      ),
    sahMigrationInProgressExists: () =>
      Promise.resolve(state.migratingMarkerActive),
    writeSahMigrationInProgressMarker: () => {
      state.migratingMarkerActive = true;
      return Promise.resolve();
    },
    clearSahMigrationInProgressMarker: () => {
      state.migratingMarkerActive = false;
      return Promise.resolve();
    },
    ...(options.streamOpfsChunkBytes
      ? {
          readOpfsRootFileChunks: (dbPath) => {
            const bytes = opfsRootFiles.get(dbPath);
            if (!bytes) return Promise.resolve(null);
            const chunkSize = options.streamOpfsChunkBytes ?? bytes.byteLength;
            let offset = 0;
            return Promise.resolve(() => {
              if (offset >= bytes.byteLength) return Promise.resolve(undefined);
              const end = Math.min(offset + chunkSize, bytes.byteLength);
              const slice = bytes.slice(offset, end);
              offset = end;
              return Promise.resolve(slice);
            });
          },
        }
      : {}),
    writeSahMigrationMarker: (dbPath) => {
      state.markerWrites.push(dbPath);
      return Promise.resolve();
    },
    ...(options.allowMemoryFallback !== undefined
      ? { allowMemoryFallback: () => options.allowMemoryFallback ?? false }
      : {}),
  };
}

/**
 * Builds a test harness backed by real `@sqlite.org/sqlite-wasm` databases
 * while recording OPFS and SAH-pool lifecycle transitions.
 * 실제 `@sqlite.org/sqlite-wasm` 데이터베이스를 사용하면서 OPFS 및 SAH 풀
 * 생명주기 전환을 기록하는 테스트 하네스를 생성한다.
 *
 * @param sqlite3 - Initialized real SQLite WASM module. 초기화된 실제 SQLite WASM 모듈.
 * @param options - Initial virtual files and failure toggles. 초기 가상 파일 및 오류 주입 옵션.
 * @returns Module, OPFS environment, and recorded state. 모듈, OPFS 환경 및 기록 상태.
 */
function createRealSqliteSahHarness(
  sqlite3: Sqlite3Static,
  options: SahHarnessOptions = {},
): SahHarnessResult {
  const sahFiles = new Map<string, Uint8Array>(options.sahFiles ?? []);
  const opfsRootFiles = new Map<string, Uint8Array>(
    options.opfsRootFiles ?? [],
  );
  const state: SahHarnessState = {
    installCalls: [],
    reserveCalls: [],
    importCalls: [],
    importChunkCounts: [],
    exportCalls: 0,
    unlinkCalls: [],
    markerWrites: [],
    migratingMarkerActive: options.sahMigrationInProgress ?? false,
    opfsDbOpens: [],
    pauseCalls: 0,
    unpauseCalls: 0,
    paused: false,
    sahFiles,
  };

  const pool = createHarnessSahPool(sqlite3, sahFiles, state);
  const exposeInstall = options.exposeInstallOpfsSAHPoolVfs ?? true;
  const exposeOpfsDb = options.exposeOpfsDb ?? true;
  const OpfsDb = createHarnessOpfsDbConstructor(sqlite3, opfsRootFiles, state);

  const module: WebSqliteModule = {
    oo1: {
      DB: sqlite3.oo1.DB,
      ...(exposeOpfsDb ? { OpfsDb } : {}),
    },
    capi: {
      sqlite3_js_db_export: (db) => {
        state.exportCalls += 1;
        return sqlite3.capi.sqlite3_js_db_export(db);
      },
    },
    ...(exposeInstall
      ? {
          installOpfsSAHPoolVfs: (opts) => {
            state.installCalls.push({
              directory: opts.directory,
              initialCapacity: opts.initialCapacity,
              preserveOnInitFailure: opts.preserveOnInitFailure,
              forceReinitIfPreviouslyFailed: opts.forceReinitIfPreviouslyFailed,
            });
            return options.failInstallWith
              ? Promise.reject(options.failInstallWith)
              : Promise.resolve(pool);
          },
        }
      : {}),
  };

  const env = createHarnessOpfsEnv(opfsRootFiles, options, state);
  return { module, env, state };
}

describe("createWebSqliteExecutor — SAH pool persistence", () => {
  test("opens an existing b7870 database in /.risuai-sahpool-v1 without resetting it", async () => {
    const existingBytes = createSeededSqliteBytes(
      realSqlite3,
      `
        CREATE TABLE system_storage_meta (singleton INTEGER PRIMARY KEY, initialized INTEGER, revision INTEGER);
        INSERT INTO system_storage_meta (singleton, initialized, revision) VALUES (1, 1, 77);
      `,
    );
    const harness = createRealSqliteSahHarness(realSqlite3, {
      sahFiles: new Map([["/risuai-local.sqlite3", existingBytes]]),
      sahMarkerExists: true,
    });

    const executor = await createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env });
    try {
      expect(harness.state.installCalls).toEqual([
        {
          directory: SAH_POOL_DIRECTORY,
          initialCapacity: SAH_POOL_CAPACITY,
          preserveOnInitFailure: true,
          forceReinitIfPreviouslyFailed: true,
        },
      ]);
      expect(harness.state.reserveCalls).toEqual([SAH_POOL_CAPACITY]);
      expect(harness.state.opfsDbOpens).toEqual([]);
      expect(harness.state.importCalls).toEqual([]);

      const rows = await executor.query(
        "SELECT initialized, revision FROM system_storage_meta WHERE singleton = 1",
      );
      expect(rows).toEqual([{ initialized: 1, revision: 77 }]);

      const fkRows = await executor.query("PRAGMA foreign_keys");
      expect(fkRows).toEqual([{ foreign_keys: 1 }]);
    } finally {
      await executor.close();
    }
    expect(harness.state.pauseCalls).toBe(1);
    expect(harness.state.paused).toBe(true);
  });
});

describe("createWebSqliteExecutor — SAH pool migration", () => {
  test("migrates a legacy OPFS root database into SAH pool when SAH pool has no copy", async () => {
    const legacyBytes = createSeededSqliteBytes(
      realSqlite3,
      `
        CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL);
        INSERT INTO characters (id, name) VALUES ('char-1', 'Iris');
      `,
    );
    const harness = createRealSqliteSahHarness(realSqlite3, {
      opfsRootFiles: new Map([["/risuai-local.sqlite3", legacyBytes]]),
    });

    const executor = await createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env });
    try {
      expect(harness.state.opfsDbOpens).toEqual(["/risuai-local.sqlite3"]);
      expect(harness.state.importCalls).toEqual(["/risuai-local.sqlite3"]);
      expect(harness.state.markerWrites).toEqual(["/risuai-local.sqlite3"]);

      const rows = await executor.query(
        "SELECT id, name FROM characters WHERE id = ?",
        ["char-1"],
      );
      expect(rows).toEqual([{ id: "char-1", name: "Iris" }]);
    } finally {
      await executor.close();
    }
  });
});

describe("createWebSqliteExecutor — streamed chunk migration", () => {
  test("streams legacy OPFS migration in chunks without calling sqlite3_js_db_export", async () => {
    const legacyBytes = createSeededSqliteBytes(
      realSqlite3,
      `
        CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL);
        INSERT INTO characters (id, name) VALUES ('char-stream', 'Safari');
      `,
    );
    const harness = createRealSqliteSahHarness(realSqlite3, {
      opfsRootFiles: new Map([["/risuai-local.sqlite3", legacyBytes]]),
      streamOpfsChunkBytes: 4096,
    });

    const executor = await createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env });
    try {
      expect(harness.state.exportCalls).toBe(0);
      expect(harness.state.importChunkCounts[0]).toBeGreaterThan(1);
      expect(harness.state.markerWrites).toEqual(["/risuai-local.sqlite3"]);
      const rows = await executor.query(
        "SELECT id, name FROM characters WHERE id = ?",
        ["char-stream"],
      );
      expect(rows).toEqual([{ id: "char-stream", name: "Safari" }]);
    } finally {
      await executor.close();
    }
  });
});

describe("createWebSqliteExecutor — SAH pool pause/unpause", () => {
  test("unpauses a previously paused SAH pool when reopening in the same worker", async () => {
    const harness = createRealSqliteSahHarness(realSqlite3);
    const first = await createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env });
    await first.execBatch(SQLITE_SCHEMA_SQL);
    await first.execute(
      "INSERT INTO system__settings (key, text_val) VALUES (?, ?)",
      ["didFirstSetup", "true"],
    );
    await first.close();
    expect(harness.state.paused).toBe(true);

    const second = await createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env });
    try {
      expect(harness.state.unpauseCalls).toBe(1);
      expect(harness.state.paused).toBe(false);
      expect(
        await second.query(
          "SELECT text_val FROM system__settings WHERE key = ?",
          ["didFirstSetup"],
        ),
      ).toEqual([{ text_val: "true" }]);
    } finally {
      await second.close();
    }
  });
});

describe("createWebSqliteExecutor — lock errors and fallbacks", () => {
  test("does not silently fall back to legacy OPFS or :memory: when SAH pool lock fails", async () => {
    const harness = createRealSqliteSahHarness(realSqlite3, {
      failInstallWith: new Error("NoModificationAllowedError: handle locked"),
    });

    await expect(
      createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env }),
    ).rejects.toThrow(/Failed to acquire SQLite SAH pool/);
    expect(harness.state.opfsDbOpens).toEqual([]);
  });

  test("throws when OPFS APIs are unavailable and memory fallback is not opted in", async () => {
    const harness = createRealSqliteSahHarness(realSqlite3, {
      exposeInstallOpfsSAHPoolVfs: false,
      exposeOpfsDb: false,
      hasSyncAccessHandleSupport: false,
      allowMemoryFallback: false,
    });

    await expect(
      createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env }),
    ).rejects.toThrow(/OPFS is unavailable/);
  });
});

describe("createWebSqliteExecutor — opt-in in-memory mode", () => {
  test("falls back to in-memory SQLite only when allowMemoryFallback is explicitly enabled", async () => {
    const harness = createRealSqliteSahHarness(realSqlite3, {
      exposeInstallOpfsSAHPoolVfs: false,
      exposeOpfsDb: false,
      hasSyncAccessHandleSupport: false,
      allowMemoryFallback: true,
    });

    const executor = await createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env });
    try {
      await executor.transaction(async (tx) => {
        await tx.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)");
        await tx.execute("INSERT INTO notes (id, body) VALUES (?, ?)", [
          1,
          "hello",
        ]);
      });
      const rows = await executor.query("SELECT id, body FROM notes");
      expect(rows).toEqual([{ id: 1, body: "hello" }]);
    } finally {
      await executor.close();
    }
  });

  test("opens :memory: directly without invoking SAH pool installer", async () => {
    const harness = createRealSqliteSahHarness(realSqlite3);
    const executor = await createWebSqliteExecutor(":memory:", { sqlite3: harness.module, env: harness.env });
    try {
      expect(harness.state.installCalls).toEqual([]);
      const rows = await executor.query("SELECT 1 AS ok");
      expect(rows).toEqual([{ ok: 1 }]);
    } finally {
      await executor.close();
    }
  });
});

describe("createSqliteDriver — init failure cleanup", () => {
  test("closes the executor and pauses the SAH pool when storage.init() throws", async () => {
    const unsupportedBytes = createSeededSqliteBytes(
      realSqlite3,
      `
        ${SQLITE_SCHEMA_SQL}
        INSERT OR REPLACE INTO system__storage_meta (singleton, schema_version, schema_layout)
        VALUES (1, 999, 'unsupported-layout');
      `,
    );
    const harness = createRealSqliteSahHarness(realSqlite3, {
      sahFiles: new Map([["/risuai-local.sqlite3", unsupportedBytes]]),
      sahMarkerExists: true,
    });
    const driver = createSqliteDriver({
      platform: "web",
      backendKind: "web-sqlite",
      createExecutor: () =>
        createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env }),
    });

    await expect(driver.createStorage({})).rejects.toThrow(
      /Unsupported SQLite schema metadata/,
    );
    expect(harness.state.pauseCalls).toBe(1);
    expect(harness.state.paused).toBe(true);
  });
});

/**
 * Builds an in-memory OPFS directory tree that enforces WHATWG File System
 * single-segment name validation (rejecting names containing `/`).
 * WHATWG File System 단일 세그먼트 이름 규칙(`/` 포함 거부)을 강제하는
 * 인메모리 OPFS 디렉토리 트리를 생성한다.
 *
 * @param entries - Nested directory/file structure. 중첩 디렉토리/파일 구조.
 * @returns {@link OpfsDirectoryLike} root handle. {@link OpfsDirectoryLike} 루트 핸들.
 */
function createVirtualOpfsDirectory(
  entries: Readonly<Record<string, OpfsDirectoryLike | OpfsFileLike>>,
): OpfsDirectoryLike {
  const assertSingleSegment = (name: string): void => {
    if (name.includes("/")) {
      throw new TypeError(`Invalid path segment containing '/': ${name}`);
    }
  };
  return {
    getDirectoryHandle: (name) => {
      assertSingleSegment(name);
      const entry = entries[name];
      if (!entry || !("getDirectoryHandle" in entry)) {
        return Promise.reject(
          new DOMException(`Directory not found: ${name}`, "NotFoundError"),
        );
      }
      return Promise.resolve(entry);
    },
    getFileHandle: (name) => {
      assertSingleSegment(name);
      const entry = entries[name];
      if (!entry || "getDirectoryHandle" in entry) {
        return Promise.reject(
          new DOMException(`File not found: ${name}`, "NotFoundError"),
        );
      }
      return Promise.resolve(entry);
    },
  };
}

describe("openOpfsFileHandle — nested OPFS directory traversal", () => {
  test("traverses parent directories and returns null for missing parents", async () => {
    const fileHandle: OpfsFileLike = {
      getFile: () => Promise.resolve(new Blob(["sqlite"])),
    };
    const root = createVirtualOpfsDirectory({
      folder: createVirtualOpfsDirectory({
        sub: createVirtualOpfsDirectory({
          "risuai-local.sqlite3": fileHandle,
        }),
      }),
    });

    const found = await openOpfsFileHandle(
      root,
      "/folder/sub/risuai-local.sqlite3",
    );
    expect(found).toBe(fileHandle);

    const missingParent = await openOpfsFileHandle(
      root,
      "/missing/sub/risuai-local.sqlite3",
    );
    expect(missingParent).toBeNull();
  });
});

describe("createWebSqliteExecutor — partial migration recovery", () => {
  test("unlinks and re-migrates only when the in-progress migration marker exists", async () => {
    const legacyBytes = createSeededSqliteBytes(
      realSqlite3,
      `
        CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL);
        INSERT INTO characters (id, name) VALUES ('char-recovered', 'Recovered');
      `,
    );
    const corruptedPartialBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const harness = createRealSqliteSahHarness(realSqlite3, {
      sahFiles: new Map([["/risuai-local.sqlite3", corruptedPartialBytes]]),
      opfsRootFiles: new Map([["/risuai-local.sqlite3", legacyBytes]]),
      sahMarkerExists: false,
      sahMigrationInProgress: true,
    });

    const executor = await createWebSqliteExecutor("risuai-local.sqlite3", { sqlite3: harness.module, env: harness.env });
    try {
      expect(harness.state.unlinkCalls).toEqual(["/risuai-local.sqlite3"]);
      expect(harness.state.importCalls).toEqual(["/risuai-local.sqlite3"]);
      expect(harness.state.markerWrites).toEqual(["/risuai-local.sqlite3"]);
      expect(harness.state.migratingMarkerActive).toBe(false);
      const rows = await executor.query(
        "SELECT id, name FROM characters WHERE id = ?",
        ["char-recovered"],
      );
      expect(rows).toEqual([{ id: "char-recovered", name: "Recovered" }]);
    } finally {
      await executor.close();
    }
  });
});

describe("createWebSqliteExecutor — pool preservation and env opt-in", () => {
  test("preserves an unmarked corrupted pool file when no migration was in progress", async () => {
    const legacyBytes = createSeededSqliteBytes(
      realSqlite3,
      "CREATE TABLE t (id INTEGER PRIMARY KEY);",
    );
    const corruptedBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const harness = createRealSqliteSahHarness(realSqlite3, {
      sahFiles: new Map([["/risuai-local.sqlite3", corruptedBytes]]),
      opfsRootFiles: new Map([["/risuai-local.sqlite3", legacyBytes]]),
      sahMarkerExists: false,
      sahMigrationInProgress: false,
    });

    await expect(
      createWebSqliteExecutor("risuai-local.sqlite3", {
        sqlite3: harness.module,
        env: harness.env,
      }),
    ).rejects.toThrow();
    expect(harness.state.unlinkCalls).toEqual([]);
    expect(harness.state.sahFiles.has("/risuai-local.sqlite3")).toBe(true);
  });

  test("defaultAllowMemoryFallback reads VITE_ALLOW_WASM_MEMORY_FALLBACK from env", () => {
    const previous = process.env.VITE_ALLOW_WASM_MEMORY_FALLBACK;
    try {
      delete process.env.VITE_ALLOW_WASM_MEMORY_FALLBACK;
      expect(defaultAllowMemoryFallback()).toBe(false);
      process.env.VITE_ALLOW_WASM_MEMORY_FALLBACK = "true";
      expect(defaultAllowMemoryFallback()).toBe(true);
    } finally {
      if (previous === undefined) {
        delete process.env.VITE_ALLOW_WASM_MEMORY_FALLBACK;
      } else {
        process.env.VITE_ALLOW_WASM_MEMORY_FALLBACK = previous;
      }
    }
  });
});
