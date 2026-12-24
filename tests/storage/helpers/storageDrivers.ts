import { mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { describe } from "vitest";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { PostgresStorage } from "../../../drivers/postgres/storage.ts";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";

/**
 * Default PostgreSQL connection URL used for storage integration tests.
 * 저장소 통합 테스트에 사용되는 기본 PostgreSQL 연결 URL.
 */
export const TEST_POSTGRES_URL =
  process.env.TEST_POSTGRES_URL ??
  "postgresql://risuai:risuai@127.0.0.1:55432/risuaitest";

const POSTGRES_TEST_ADVISORY_LOCK_KEY = 73571001;

/**
 * An initialized real `ISqlStorage` instance paired with its teardown callback.
 * 정리 콜백과 함께 초기화된 실제 `ISqlStorage` 인스턴스.
 */
export interface StorageTestHandle {
  /** Driver identifier (e.g. `"sqlite"`, `"postgres"`). 드라이버 식별자(예: `"sqlite"`, `"postgres"`). */
  readonly driverName: string;
  /** Initialized `ISqlStorage` implementation. 초기화된 `ISqlStorage` 구현체. */
  readonly storage: ISqlStorage;
  /**
   * Closes the storage connection and releases any temporary resources.
   * 저장소 연결을 닫고 임시 리소스를 해제한다.
   */
  close(): Promise<void>;
}

/**
 * Descriptor for a real `ISqlStorage` driver participating in contract tests.
 * 계약 테스트에 참여하는 실제 `ISqlStorage` 드라이버 정의.
 */
export interface StorageTestDriver {
  /** Driver identifier shown in test suite names. 테스트 스위트 이름에 표시되는 드라이버 식별자. */
  readonly name: string;
  /** Whether the driver can run in the current environment. 현재 환경에서 드라이버 실행 가능 여부. */
  readonly available: boolean;
  /**
   * Opens a clean, initialized `ISqlStorage` instance backed by a real database.
   * 실제 데이터베이스로 구동되는 깨끗하고 초기화된 `ISqlStorage` 인스턴스를 연다.
   *
   * @param prefix - Optional temp-file/label prefix for isolation. 격리를 위한 선택적 임시 파일/레이블 접두사.
   * @returns Opened storage handle with teardown. 정리 함수를 포함한 열린 저장소 핸들.
   */
  open(prefix?: string): Promise<StorageTestHandle>;
}

/**
 * Checks whether a PostgreSQL TCP endpoint accepts connections within a short timeout.
 * 설정된 PostgreSQL TCP 엔드포인트가 짧은 제한 시간 내에 연결을 수락하는지 확인한다.
 *
 * @param connectionUrl - PostgreSQL connection URL to probe. 점검할 PostgreSQL 연결 URL.
 * @returns `true` if a TCP connection succeeds, otherwise `false`. TCP 연결이 성공하면 `true`, 아니면 `false`.
 */
export function isPostgresReachable(connectionUrl: string): Promise<boolean> {
  let host = "127.0.0.1";
  let port = 5432;
  try {
    const parsed = new URL(connectionUrl);
    host = parsed.hostname || host;
    port = parsed.port ? Number(parsed.port) : port;
  } catch {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

/**
 * Parses the optional `TEST_STORAGE_DRIVERS` comma-separated filter list.
 * 선택적 `TEST_STORAGE_DRIVERS` 쉼표 구분 필터 목록을 파싱한다.
 *
 * @returns Set of enabled driver names, or `null` when all registered drivers are enabled.
 * 활성화된 드라이버 이름 집합 또는 모든 등록 드라이버가 활성화된 경우 `null`.
 */
function parseRequestedDriverFilter(): Set<string> | null {
  const raw = process.env.TEST_STORAGE_DRIVERS?.trim();
  if (!raw) return null;
  const names = raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  return names.length > 0 ? new Set(names) : null;
}

/**
 * Opens an isolated file-backed real SQLite `ISqlStorage` instance.
 * 격리된 파일 기반 실제 SQLite `ISqlStorage` 인스턴스를 연다.
 *
 * @param prefix - Optional temp directory prefix. 선택적 임시 디렉터리 접두사.
 * @returns Opened SQLite storage handle. 열린 SQLite 저장소 핸들.
 */
export async function openSqliteFileStorage(
  prefix = "risuai-sql-test-",
): Promise<StorageTestHandle> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
  const storage = new SqliteStorage(executor, "node-sqlite");
  try {
    await storage.init();
  } catch (error) {
    try {
      await storage.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    throw error;
  }

  return {
    driverName: "sqlite",
    storage,
    async close(): Promise<void> {
      try {
        await storage.close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * Opens an in-memory real SQLite `ISqlStorage` instance for fast runtime/UI tests.
 * 빠른 런타임/UI 테스트를 위해 인메모리 실제 SQLite `ISqlStorage` 인스턴스를 연다.
 *
 * @returns Opened in-memory SQLite storage handle. 열린 인메모리 SQLite 저장소 핸들.
 */
export async function openInMemorySqlStorage(): Promise<StorageTestHandle> {
  const storage = new SqliteStorage(
    createNodeSqliteExecutor(":memory:"),
    "node-sqlite",
  );
  try {
    await storage.init();
  } catch (error) {
    await storage.close();
    throw error;
  }

  return {
    driverName: "sqlite",
    storage,
    async close(): Promise<void> {
      await storage.close();
    },
  };
}

/**
 * Opens an isolated real PostgreSQL `ISqlStorage` instance guarded by a session advisory lock.
 * 세션 어드바이저리 락으로 격리된 실제 PostgreSQL `ISqlStorage` 인스턴스를 연다.
 *
 * @param connectionUrl - PostgreSQL connection URL. PostgreSQL 연결 URL.
 * @returns Opened PostgreSQL storage handle. 열린 PostgreSQL 저장소 핸들.
 */
export async function openPostgresStorage(
  connectionUrl = TEST_POSTGRES_URL,
): Promise<StorageTestHandle> {
  const lockClient = new Client({ connectionString: connectionUrl });
  await lockClient.connect();
  let lockHeld = false;
  let storage: PostgresStorage | null = null;
  try {
    await lockClient.query("SELECT pg_advisory_lock($1)", [
      POSTGRES_TEST_ADVISORY_LOCK_KEY,
    ]);
    lockHeld = true;
    await lockClient.query(
      "DROP SCHEMA IF EXISTS cold, chat, character, system CASCADE",
    );
    storage = new PostgresStorage(connectionUrl);
    await storage.init();
  } catch (error) {
    if (storage) {
      await storage.close().catch(() => {});
    }
    if (lockHeld) {
      await lockClient
        .query("SELECT pg_advisory_unlock($1)", [
          POSTGRES_TEST_ADVISORY_LOCK_KEY,
        ])
        .catch(() => {});
    }
    await lockClient.end().catch(() => {});
    throw error;
  }

  const activeStorage = storage;
  return {
    driverName: "postgres",
    storage: activeStorage,
    async close(): Promise<void> {
      try {
        await activeStorage.close();
      } finally {
        try {
          await lockClient.query("SELECT pg_advisory_unlock($1)", [
            POSTGRES_TEST_ADVISORY_LOCK_KEY,
          ]);
        } finally {
          await lockClient.end();
        }
      }
    },
  };
}

const requirePostgres = Boolean(process.env.CI || process.env.TEST_POSTGRES_URL);
const postgresReachable =
  requirePostgres || (await isPostgresReachable(TEST_POSTGRES_URL));

/**
 * Registered real `ISqlStorage` drivers for multi-driver contract testing.
 * Add new drivers (e.g. Oracle, Azure SQL) here so every contract suite runs against them automatically.
 * 다중 드라이버 계약 테스트용으로 등록된 실제 `ISqlStorage` 드라이버 목록.
 * 새 드라이버(예: Oracle, Azure SQL)를 여기에 추가하면 모든 계약 스위트가 자동으로 실행된다.
 */
export const SQL_STORAGE_TEST_DRIVERS: readonly StorageTestDriver[] = [
  {
    name: "sqlite",
    available: true,
    open: (prefix) => openSqliteFileStorage(prefix),
  },
  {
    name: "postgres",
    available: postgresReachable,
    open: () => openPostgresStorage(TEST_POSTGRES_URL),
  },
];

/**
 * Returns the registered storage drivers filtered by `TEST_STORAGE_DRIVERS` when set.
 * `TEST_STORAGE_DRIVERS`가 설정된 경우 해당 필터가 적용된 등록 드라이버 목록을 반환한다.
 *
 * @returns Filtered list of storage test drivers. 필터링된 저장소 테스트 드라이버 목록.
 */
export function getSqlStorageTestDrivers(): readonly StorageTestDriver[] {
  const filter = parseRequestedDriverFilter();
  if (!filter) return SQL_STORAGE_TEST_DRIVERS;
  return SQL_STORAGE_TEST_DRIVERS.filter((driver) =>
    filter.has(driver.name.toLowerCase()),
  );
}

/**
 * Runs an `ISqlStorage` contract test suite against every registered real storage driver.
 * Drivers whose backing database is unavailable in the current environment are skipped cleanly.
 * 등록된 모든 실제 저장소 드라이버를 대상으로 `ISqlStorage` 계약 테스트 스위트를 실행한다.
 * 현재 환경에서 백엔드 데이터베이스를 사용할 수 없는 드라이버는 깔끔하게 건너뛴다.
 *
 * @param title - Suite title describing the `ISqlStorage` behavior under test. 테스트 대상 `ISqlStorage` 동작을 설명하는 스위트 제목.
 * @param defineSuite - Callback that registers tests using the provided `StorageTestDriver`. 제공된 `StorageTestDriver`로 테스트를 등록하는 콜백.
 */
export function describeSqlStorage(
  title: string,
  defineSuite: (driver: StorageTestDriver) => void,
): void {
  for (const driver of getSqlStorageTestDrivers()) {
    describe.skipIf(!driver.available)(`${title} [${driver.name}]`, () => {
      defineSuite(driver);
    });
  }
}

/**
 * Runs a single test callback against a freshly opened `ISqlStorage` handle and guarantees cleanup.
 * 새로 열린 `ISqlStorage` 핸들로 단일 테스트 콜백을 실행하고 정리를 보장한다.
 *
 * @param driver - Storage test driver to open. 열 저장소 테스트 드라이버.
 * @param fn - Async test body receiving the initialized `ISqlStorage`. 초기화된 `ISqlStorage`를 받는 비동기 테스트 본문.
 * @param prefix - Optional temp-directory prefix. 선택적 임시 디렉터리 접두사.
 */
export async function withSqlStorage(
  driver: StorageTestDriver,
  fn: (storage: ISqlStorage) => Promise<void>,
  prefix?: string,
): Promise<void> {
  const handle = await driver.open(prefix);
  try {
    await fn(handle.storage);
  } finally {
    await handle.close();
  }
}
