import { afterEach, describe, expect, test } from "vitest";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import { getPluginDatabaseView } from "src/ts/plugins/apiV3/host/data.svelte";
import {
  countQueries,
  resetTrace,
  withCachedStorage,
} from "../storage/helpers/tracedCachedStorage.ts";

/**
 * Builds a wide plain object whose own keys exceed the 32 KiB cache budget.
 * 자체 키 비용만으로 32 KiB 캐시 예산을 초과하는 폭이 넓은 일반 객체를 생성함.
 *
 * @param count - Number of own keys to populate. 채울 자체 키 개수.
 * @returns Wide object record. 폭이 넓은 객체 레코드.
 */
function buildWideObject(count: number): Record<string, number> {
  const wide: Record<string, number> = {};
  for (let i = 0; i < count; i += 1) {
    wide[`k${i}`] = i;
  }
  return wide;
}

interface NestedTestNode {
  leaf?: boolean;
  a?: NestedTestNode;
}

/**
 * Builds a deeply nested plain object chain of the given depth.
 * 지정된 깊이의 중첩 일반 객체 체인을 생성함.
 *
 * @param depth - Number of nested object wrappers. 중첩 객체 래퍼 깊이.
 * @returns Deeply nested object. 깊게 중첩된 객체.
 */
function buildNestedObject(depth: number): NestedTestNode {
  let current: NestedTestNode = { leaf: true };
  for (let i = 0; i < depth; i += 1) {
    current = { a: current };
  }
  return current;
}

/**
 * Verifies bounded pluginCustomStorage caching, mutation isolation, invalidation,
 * and oversized-value bypass (including wide arrays and wide objects).
 * 제한된 `pluginCustomStorage` 캐싱, 변이 격리, 무효화, 대용량 값 우회
 * (폭이 넓은 배열·객체 포함)를 검증함.
 */
async function verifyPluginStorageCaching(): Promise<void> {
  await withCachedStorage(async (_storage, trace, sql) => {
    await sql.pluginCustomStorage.set("provider_cfg", { model: "gpt-test" });
    await sql.pluginCustomStorage.set("oversized", "x".repeat(40 * 1024));

    resetTrace(trace);
    const first = await sql.pluginCustomStorage.get("provider_cfg");
    const second = await sql.pluginCustomStorage.get("provider_cfg");
    expect(first).toEqual({ model: "gpt-test" });
    expect(second).toEqual({ model: "gpt-test" });
    expect(first).not.toBe(second);
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(1);

    // Oversized values bypass the cache to protect 4GB Android RAM budgets.
    // 4GB Android RAM 예산을 보호하기 위해 대용량 값은 캐시를 우회함.
    resetTrace(trace);
    expect(await sql.pluginCustomStorage.get("oversized")).toHaveLength(
      40 * 1024,
    );
    expect(await sql.pluginCustomStorage.get("oversized")).toHaveLength(
      40 * 1024,
    );
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(2);

    // Oversized nested objects also bypass the cache without serializing the full payload.
    // 대용량 중첩 객체 역시 전체 직렬화 없이 캐시를 우회함.
    await sql.pluginCustomStorage.set("oversized_obj", {
      blob: "y".repeat(40 * 1024),
    });
    resetTrace(trace);
    expect(await sql.pluginCustomStorage.get("oversized_obj")).toBeDefined();
    expect(await sql.pluginCustomStorage.get("oversized_obj")).toBeDefined();
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(2);

    // Concurrent in-flight reads of an oversized object share the load and skip structuredClone for all waiters.
    // 대용량 객체의 동시 인플라이트 읽기는 로드를 공유하며 모든 대기자에서 structuredClone을 건너뜀.
    resetTrace(trace);
    const [concurrentA, concurrentB] = await Promise.all([
      sql.pluginCustomStorage.get("oversized_obj"),
      sql.pluginCustomStorage.get("oversized_obj"),
    ]);
    expect(concurrentA).toBeDefined();
    expect(concurrentA).toBe(concurrentB);
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(1);

    // Wide arrays and wide objects bypass the cache on structural budget alone.
    // 폭이 넓은 배열과 객체도 구조 예산만으로 캐시를 우회함.
    await sql.pluginCustomStorage.set(
      "wide_array",
      Array.from({ length: 20_000 }, (_, i) => i),
    );
    resetTrace(trace);
    expect(await sql.pluginCustomStorage.get("wide_array")).toHaveLength(20_000);
    expect(await sql.pluginCustomStorage.get("wide_array")).toHaveLength(20_000);
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(2);

    await sql.pluginCustomStorage.set("wide_object", buildWideObject(10_000));
    resetTrace(trace);
    expect(await sql.pluginCustomStorage.get("wide_object")).toBeDefined();
    expect(await sql.pluginCustomStorage.get("wide_object")).toBeDefined();
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(2);

    // Mutations invalidate cached pluginCustomStorage reads immediately.
    // 쓰기 변경 시 캐시된 pluginCustomStorage 읽기가 즉시 무효화됨.
    await sql.pluginCustomStorage.set("provider_cfg", { model: "gpt-next" });
    resetTrace(trace);
    expect(await sql.pluginCustomStorage.get("provider_cfg")).toEqual({
      model: "gpt-next",
    });
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(1);
  }, "risuai-plugin-storage-cache-");
}

/**
 * Verifies UTF-8 byte accounting, deep-nesting bypass, and `"count"` key
 * namespace isolation in `pluginCustomStorage` caching.
 * `pluginCustomStorage` 캐싱의 UTF-8 바이트 계산, 깊은 중첩 우회, `"count"` 키
 * 네임스페이스 격리를 검증함.
 */
async function verifyPluginStorageEdgeCases(): Promise<void> {
  await withCachedStorage(async (_storage, trace, sql) => {
    // Multi-byte UTF-8 strings exceeding 32 KiB bypass the cache despite <= 32,768 UTF-16 code units.
    // UTF-16 길이는 32,768 이하여도 UTF-8 바이트가 32 KiB를 넘는 멀티바이트 문자열은 캐시를 우회함.
    await sql.pluginCustomStorage.set("multibyte_str", "한".repeat(20_000));
    resetTrace(trace);
    expect(await sql.pluginCustomStorage.get("multibyte_str")).toHaveLength(
      20_000,
    );
    expect(await sql.pluginCustomStorage.get("multibyte_str")).toHaveLength(
      20_000,
    );
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(2);

    // Deeply nested values bypass caching and cloning so reads never hit structuredClone stack overflow.
    // 깊게 중첩된 값은 캐싱과 복제를 우회해 structuredClone 스택 오버플로 없이 읽히도록 보장함.
    await sql.pluginCustomStorage.set("deep_obj", buildNestedObject(1_700));
    resetTrace(trace);
    expect(await sql.pluginCustomStorage.get("deep_obj")).toBeDefined();
    expect(await sql.pluginCustomStorage.get("deep_obj")).toBeDefined();
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(2);

    // Key named "count" must not collide with the cached count() entry in the shared LRU.
    // "count"라는 이름의 키는 공유 LRU의 count() 캐시 항목과 충돌하지 않아야 함.
    await sql.pluginCustomStorage.set("count", { value: 42 });
    resetTrace(trace);
    for (let i = 0; i < 3; i += 1) {
      expect(await sql.pluginCustomStorage.count()).toBeGreaterThan(0);
      expect(await sql.pluginCustomStorage.get("count")).toEqual({ value: 42 });
    }
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(2);
  }, "risuai-plugin-storage-cache-");
}

/**
 * Verifies `getPluginDatabaseView` batches preset/setting reads and reads
 * `pluginCustomStorage` once instead of issuing serial per-key queries.
 * `getPluginDatabaseView`가 키별 직렬 조회 대신 프리셋·설정 읽기를 일괄 처리하고
 * `pluginCustomStorage`를 한 번만 읽는지 검증함.
 */
async function verifyBatchedPluginDatabaseView(): Promise<void> {
  await withCachedStorage(async (_storage, trace, sql) => {
    const preset = await sql.preset.create("Batch Preset");
    await sql.preset.update(preset.id, {
      temperature: 77,
      maxContext: 16384,
      maxResponse: 2048,
    });
    await sql.preset.active.set(preset.id);
    await sql.setting.set("theme", "dark");
    await sql.pluginCustomStorage.set("api_key_alias", "my-provider");

    resetTrace(trace);
    const view = await getPluginDatabaseView();
    expect(view.temperature).toBe(77);
    expect(view.maxContext).toBe(16384);
    expect(view.maxResponse).toBe(2048);
    expect(view.theme).toBe("dark");
    expect(view.api_key_alias).toBe("my-provider");
    expect(view.pluginCustomStorage?.api_key_alias).toBe("my-provider");

    // Preset active + single batched preset.read (not 8 separate preset reads).
    // 활성 프리셋 조회 + 단일 일괄 preset.read(프리셋 개별 조회 8회가 아님).
    expect(countQueries(trace, "system__bot_presets")).toBeLessThanOrEqual(2);
    // Batched setting.getMany + active pointers (not 10 separate setting reads).
    // 일괄 setting.getMany + 활성 포인터 조회(설정 개별 조회 10회가 아님).
    expect(countQueries(trace, "system__settings")).toBeLessThanOrEqual(4);
    // Single pass over pluginCustomStorage (count + keys + 1 get = 3, not 2x).
    // pluginCustomStorage 단일 순회(count + keys + get 1회 = 3회, 2배 중복 없음).
    expect(countQueries(trace, "system__plugin_custom_storage")).toBe(3);
  }, "risuai-plugin-storage-cache-");
}

/**
 * Verifies requested preset keys keep precedence over same-named
 * `pluginCustomStorage` entries even when no presets exist.
 * 프리셋이 하나도 없어도 요청한 프리셋 키가 같은 이름의 `pluginCustomStorage`
 * 항목보다 우선순위를 유지하는지 검증함.
 */
async function verifyEmptyPresetKeyPrecedence(): Promise<void> {
  await withCachedStorage(async (_storage, _trace, sql) => {
    await sql.pluginCustomStorage.set("temperature", "private setting");

    const view = await getPluginDatabaseView();
    expect(view.temperature).toBeUndefined();
    expect(view.pluginCustomStorage?.temperature).toBe("private setting");
  }, "risuai-plugin-storage-cache-");
}

describe("Plugin V3 storage read cache and batched database snapshot", () => {
  afterEach(() => {
    setSqlStorageForTesting(null);
  });

  test("caches lightweight pluginCustomStorage reads while bypassing oversized values", verifyPluginStorageCaching);
  test("handles UTF-8 byte budgets, deep nesting, and count key namespace isolation", verifyPluginStorageEdgeCases);
  test("batches preset, setting, and pluginCustomStorage reads in getPluginDatabaseView", verifyBatchedPluginDatabaseView);
  test("preserves preset key precedence over pluginCustomStorage when no preset exists", verifyEmptyPresetKeyPrecedence);
});
