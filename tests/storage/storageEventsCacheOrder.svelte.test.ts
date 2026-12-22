import { flushSync } from "svelte";
import { describe, expect, test } from "vitest";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import { createSqlQuery, type SqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import {
  batchStorageNotifications,
  onStorageChanged,
  trackSettingKeys,
} from "src/ts/storage/sql/storageEvents.svelte";

/**
 * Waits until a `SqlQuery` finishes loading by yielding across macrotasks.
 * 매크로태스크를 양보하며 `SqlQuery` 로딩 완료를 기다린다.
 *
 * @param query - Active reactive SQL query handle. 활성 반응형 SQL 쿼리 핸들.
 */
async function waitForQuerySettled<T>(query: SqlQuery<T>): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 5));
    flushSync();
    if (!query.loading && query.data !== undefined) return;
  }
  throw new Error("Timed out waiting for reactive SQL query to settle");
}

/**
 * Runs the onboarding setting cache invalidation race scenario against real SQLite.
 * 실제 SQLite에서 온보딩 설정 캐시 무효화 경쟁 조건 시나리오를 실행한다.
 */
async function verifyCacheInvalidatesBeforeReactiveBump(): Promise<void> {
  const storage = new SqliteStorage(createNodeSqliteExecutor(":memory:"));
  let unsubscribe = () => {};
  let disposeRoot = () => {};
  try {
    await storage.init();
    // Register an earlier async listener so read-cache invalidation runs second.
    // 읽기 캐시 무효화가 두 번째로 실행되도록 선행 비동기 리스너를 먼저 등록한다.
    unsubscribe = onStorageChanged("setting", async () => {
      await Promise.resolve();
    });
    setSqlStorageForTesting(storage);
    const sql = await getSqlStorage();

    // Prime the cached setting value as absent before mounting the reactive query.
    // 반응형 쿼리를 마운트하기 전에 미설정 값을 캐시에 적재한다.
    const primed = await sql.setting.getMany(["didFirstSetup"]);
    expect(primed.didFirstSetup).toBeUndefined();

    let query: SqlQuery<Partial<Pick<SettingFields, "didFirstSetup">>> | null =
      null;
    disposeRoot = $effect.root(() => {
      query = createSqlQuery({
        query: async () => {
          trackSettingKeys(["didFirstSetup"]);
          const active = await getSqlStorage();
          return active.setting.getMany(["didFirstSetup"]);
        },
      });
    });

    if (!query) throw new Error("Reactive query failed to initialize");
    const activeQuery: SqlQuery<Partial<Pick<SettingFields, "didFirstSetup">>> =
      query;
    await waitForQuerySettled(activeQuery);
    expect(activeQuery.data?.didFirstSetup).toBeUndefined();

    await batchStorageNotifications(async () => {
      await sql.setting.set("didFirstSetup", true);
    });
    await waitForQuerySettled(activeQuery);
    expect(activeQuery.data?.didFirstSetup).toBe(true);
  } finally {
    disposeRoot();
    unsubscribe();
    setSqlStorageForTesting(null);
    await storage.close();
  }
}

/**
 * Verifies that read-after-write inside `batchStorageNotifications` never
 * reads a stale cached count (`createNewCharacter` regression).
 * `batchStorageNotifications` 내부의 쓰기 직후 읽기가 오래된 캐시 개수를
 * 반환하지 않는지 검증한다(`createNewCharacter` 회귀 방지).
 */
async function verifyReadAfterWriteInsideBatch(): Promise<void> {
  const storage = new SqliteStorage(createNodeSqliteExecutor(":memory:"));
  try {
    await storage.init();
    setSqlStorageForTesting(storage);
    const sql = await getSqlStorage();

    expect(await sql.character.count()).toBe(0);
    await batchStorageNotifications(async () => {
      await sql.character.create("Hero");
      expect(await sql.character.count()).toBe(1);
    });
  } finally {
    setSqlStorageForTesting(null);
    await storage.close();
  }
}

describe("storageEvents cache invalidation ordering (real SQLite)", () => {
  test("invalidates read caches before bumping settingKeyVersions inside batched notifications", async () => {
    await verifyCacheInvalidatesBeforeReactiveBump();
  });

  test("invalidates read caches immediately for read-after-write inside batchStorageNotifications", async () => {
    await verifyReadAfterWriteInsideBatch();
  });
});
