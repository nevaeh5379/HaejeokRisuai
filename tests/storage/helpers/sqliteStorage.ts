import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import type { ISqliteExecutor } from "../../../drivers/sqlite/adapters/executor.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";
import type { StorageTestHandle } from "./storageTestTypes.ts";

export type { StorageTestHandle } from "./storageTestTypes.ts";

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
  let executor: ISqliteExecutor | null = null;
  let storage: SqliteStorage | null = null;
  try {
    executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    storage = new SqliteStorage(executor, "node-sqlite");
    await storage.init();
  } catch (error) {
    if (storage) {
      await storage.close().catch(() => {});
    } else if (executor) {
      await executor.close().catch(() => {});
    }
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  const activeStorage = storage;
  return {
    driverName: "sqlite",
    storage: activeStorage,
    async close(): Promise<void> {
      try {
        await activeStorage.close();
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
  let executor: ISqliteExecutor | null = null;
  let storage: SqliteStorage | null = null;
  try {
    executor = createNodeSqliteExecutor(":memory:");
    storage = new SqliteStorage(executor, "node-sqlite");
    await storage.init();
  } catch (error) {
    if (storage) {
      await storage.close().catch(() => {});
    } else if (executor) {
      await executor.close().catch(() => {});
    }
    throw error;
  }

  const activeStorage = storage;
  return {
    driverName: "sqlite",
    storage: activeStorage,
    async close(): Promise<void> {
      await activeStorage.close();
    },
  };
}
