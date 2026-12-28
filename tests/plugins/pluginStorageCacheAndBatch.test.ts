import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import type { ISqliteExecutor } from "../../drivers/sqlite/adapters/executor.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { getPluginDatabaseView } from "src/ts/plugins/apiV3/host/data.svelte";

interface TracedDb {
  dir: string;
  storage: SqliteStorage;
  sqls: string[];
}

/**
 * Wraps a real SQLite executor to record executed SQL statements.
 * 실행된 SQL 문을 기록하기 위해 실제 SQLite 실행기를 감쌈.
 *
 * @param inner - Underlying SQLite executor. 하위 SQLite 실행기.
 * @param sqls - Mutable array receiving SQL strings. SQL 문자열을 받는 가변 배열.
 * @returns Wrapped executor sharing the same database connection. 동일 연결을 공유하는 래퍼 실행기.
 */
function wrapExecutor(inner: ISqliteExecutor, sqls: string[]): ISqliteExecutor {
  return {
    query(sql, params) {
      sqls.push(sql);
      return inner.query(sql, params);
    },
    execute(sql, params) {
      sqls.push(sql);
      return inner.execute(sql, params);
    },
    execBatch(sql) {
      sqls.push(sql);
      return inner.execBatch(sql);
    },
    transaction(fn) {
      return inner.transaction((tx) => fn(wrapExecutor(tx, sqls)));
    },
    close: () => inner.close(),
  };
}

/**
 * Counts recorded SQL statements targeting one table.
 * 특정 테이블을 대상으로 한 기록된 SQL 문 수를 셈.
 *
 * @param sqls - Recorded SQL statements. 기록된 SQL 문 목록.
 * @param table - Table name to match. 일치시킬 테이블 이름.
 * @returns Matching statement count. 일치하는 SQL 문 개수.
 */
function countTableQueries(sqls: readonly string[], table: string): number {
  const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\b(?:FROM|INTO|UPDATE)\\s+"?${escaped}"?\\b`, "i");
  return sqls.filter((sql) => pattern.test(sql)).length;
}

/**
 * Opens a temporary real SQLite storage wrapped by the shared read cache.
 * 공유 읽기 캐시로 감싼 임시 실제 SQLite 저장소를 엶.
 *
 * @returns Opened database handle and SQL recorder. 열린 DB 핸들과 SQL 기록 배열.
 */
async function openTracedDb(): Promise<TracedDb> {
  const dir = mkdtempSync(join(tmpdir(), "risuai-plugin-storage-cache-"));
  const sqls: string[] = [];
  const storage = new SqliteStorage(
    wrapExecutor(createNodeSqliteExecutor(join(dir, "test.sqlite")), sqls),
    "node-sqlite",
  );
  await storage.init();
  setSqlStorageForTesting(storage);
  return { dir, storage, sqls };
}

/**
 * Closes a traced database and removes its temporary directory.
 * 추적용 데이터베이스를 닫고 임시 디렉터리를 삭제함.
 *
 * @param db - Opened traced database. 열린 추적 데이터베이스.
 */
async function closeTracedDb(db: TracedDb): Promise<void> {
  setSqlStorageForTesting(null);
  await db.storage.close();
  rmSync(db.dir, { recursive: true, force: true });
}

/**
 * Verifies bounded pluginCustomStorage caching, mutation isolation, invalidation,
 * and oversized-value bypass.
 * 제한된 `pluginCustomStorage` 캐싱, 변이 격리, 무효화, 대용량 값 우회를 검증함.
 */
async function verifyPluginStorageCaching(): Promise<void> {
  const db = await openTracedDb();
  try {
    const sql = await getSqlStorage();
    await sql.pluginCustomStorage.set("provider_cfg", { model: "gpt-test" });
    await sql.pluginCustomStorage.set("oversized", "x".repeat(40 * 1024));

    db.sqls.length = 0;
    const first = await sql.pluginCustomStorage.get("provider_cfg");
    const second = await sql.pluginCustomStorage.get("provider_cfg");
    expect(first).toEqual({ model: "gpt-test" });
    expect(second).toEqual({ model: "gpt-test" });
    expect(first).not.toBe(second);
    expect(countTableQueries(db.sqls, "system__plugin_custom_storage")).toBe(1);

    // Oversized values bypass the cache to protect 4GB Android RAM budgets.
    // 4GB Android RAM 예산을 보호하기 위해 대용량 값은 캐시를 우회함.
    db.sqls.length = 0;
    expect(await sql.pluginCustomStorage.get("oversized")).toHaveLength(
      40 * 1024,
    );
    expect(await sql.pluginCustomStorage.get("oversized")).toHaveLength(
      40 * 1024,
    );
    expect(countTableQueries(db.sqls, "system__plugin_custom_storage")).toBe(2);

    // Oversized nested objects also bypass the cache without serializing the full payload.
    // 대용량 중첩 객체 역시 전체 직렬화 없이 캐시를 우회함.
    await sql.pluginCustomStorage.set("oversized_obj", {
      blob: "y".repeat(40 * 1024),
    });
    db.sqls.length = 0;
    expect(await sql.pluginCustomStorage.get("oversized_obj")).toBeDefined();
    expect(await sql.pluginCustomStorage.get("oversized_obj")).toBeDefined();
    expect(countTableQueries(db.sqls, "system__plugin_custom_storage")).toBe(2);

    // Mutations invalidate cached pluginCustomStorage reads immediately.
    // 쓰기 변경 시 캐시된 pluginCustomStorage 읽기가 즉시 무효화됨.
    await sql.pluginCustomStorage.set("provider_cfg", { model: "gpt-next" });
    db.sqls.length = 0;
    expect(await sql.pluginCustomStorage.get("provider_cfg")).toEqual({
      model: "gpt-next",
    });
    expect(countTableQueries(db.sqls, "system__plugin_custom_storage")).toBe(1);
  } finally {
    await closeTracedDb(db);
  }
}

/**
 * Verifies `getPluginDatabaseView` batches preset/setting reads and reads
 * `pluginCustomStorage` once instead of issuing serial per-key queries.
 * `getPluginDatabaseView`가 키별 직렬 조회 대신 프리셋·설정 읽기를 일괄 처리하고
 * `pluginCustomStorage`를 한 번만 읽는지 검증함.
 */
async function verifyBatchedPluginDatabaseView(): Promise<void> {
  const db = await openTracedDb();
  try {
    const sql = await getSqlStorage();
    const preset = await sql.preset.create("Batch Preset");
    await sql.preset.update(preset.id, {
      temperature: 77,
      maxContext: 16384,
      maxResponse: 2048,
    });
    await sql.preset.active.set(preset.id);
    await sql.setting.set("theme", "dark");
    await sql.pluginCustomStorage.set("api_key_alias", "my-provider");

    db.sqls.length = 0;
    const view = await getPluginDatabaseView();
    expect(view.temperature).toBe(77);
    expect(view.maxContext).toBe(16384);
    expect(view.maxResponse).toBe(2048);
    expect(view.theme).toBe("dark");
    expect(view.api_key_alias).toBe("my-provider");
    expect(view.pluginCustomStorage?.api_key_alias).toBe("my-provider");

    // Preset active + single batched preset.read (not 8 separate preset reads).
    // 활성 프리셋 조회 + 단일 일괄 preset.read(프리셋 개별 조회 8회가 아님).
    expect(countTableQueries(db.sqls, "system__bot_presets")).toBeLessThanOrEqual(
      2,
    );
    // Batched setting.getMany + active pointers (not 10 separate setting reads).
    // 일괄 setting.getMany + 활성 포인터 조회(설정 개별 조회 10회가 아님).
    expect(countTableQueries(db.sqls, "system__settings")).toBeLessThanOrEqual(4);
    // Single pass over pluginCustomStorage (count + keys + 1 get = 3, not 2x).
    // pluginCustomStorage 단일 순회(count + keys + get 1회 = 3회, 2배 중복 없음).
    expect(countTableQueries(db.sqls, "system__plugin_custom_storage")).toBe(3);
  } finally {
    await closeTracedDb(db);
  }
}

describe("Plugin V3 storage read cache and batched database snapshot", () => {
  afterEach(() => {
    setSqlStorageForTesting(null);
  });

  test("caches lightweight pluginCustomStorage reads while bypassing oversized values", verifyPluginStorageCaching);
  test("batches preset, setting, and pluginCustomStorage reads in getPluginDatabaseView", verifyBatchedPluginDatabaseView);
});
