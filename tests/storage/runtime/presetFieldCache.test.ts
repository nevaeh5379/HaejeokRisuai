// @vitest-environment node

import { expect, test } from "vitest";
import { createBackendApiRouter } from "../../../backend/api/router.ts";
import { RpcSqlStorage } from "../../../frontend/api/rpcSqlStorage.ts";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "../../../frontend/ts/storage/sql/sqlStorageFactory.ts";
import { StorageDriverRegistry } from "../../../shared/storage/src/driverSpi.ts";
import {
  describeSqlStorage,
  type StorageTestDriver,
  type StorageTestHandle,
} from "../helpers/storageDrivers.ts";

interface RpcTestPair {
  handle: StorageTestHandle;
  rpc: RpcSqlStorage;
  getRpcCount: () => number;
  resetRpcCount: () => void;
}

/**
 * Opens an `RpcSqlStorage` connected to a real SQL storage backend through `BackendApiRouter`.
 * `BackendApiRouter`를 통해 실제 SQL 저장소 백엔드에 연결된 `RpcSqlStorage`를 연다.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 * @returns Handle, RPC client, and request counter helpers. 핸들, RPC 클라이언트, 요청 카운터 헬퍼.
 */
async function openRpcPair(driver: StorageTestDriver): Promise<RpcTestPair> {
  const handle = await driver.open("risuai-preset-field-cache-");
  const router = createBackendApiRouter({
    platform: "node",
    drivers: new StorageDriverRegistry(),
    getStorage: () => handle.storage,
    setStorage: () => {},
  });
  let rpcCount = 0;
  const rpc = new RpcSqlStorage(async (path, init) => {
    if (path === "/api/v1/storage/rpc" || path === "/api/v1/storage/rpc/batch") {
      rpcCount += 1;
    }
    return router.fetch(new Request(`http://localhost${path}`, init));
  }, handle.storage.backendKind);
  await rpc.init();
  rpcCount = 0;
  return {
    handle,
    rpc,
    getRpcCount: () => rpcCount,
    resetRpcCount: () => {
      rpcCount = 0;
    },
  };
}

/**
 * Closes an RPC client and its backing storage handle.
 * RPC 클라이언트와 기반 저장소 핸들을 닫는다.
 *
 * @param pair - Opened RPC test pair. 열린 RPC 테스트 쌍.
 */
async function closeRpcPair(pair: RpcTestPair): Promise<void> {
  try {
    await pair.rpc.close();
  } finally {
    await pair.handle.close();
  }
}

/**
 * Verifies preset field-level caching, missing-field merging, and write-through patches.
 * 프리셋 필드 단위 캐싱, 누락 필드 병합, write-through 패치를 검증한다.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyPresetFieldCache(driver: StorageTestDriver): Promise<void> {
  const pair = await openRpcPair(driver);
  try {
    const { rpc, getRpcCount, resetRpcCount } = pair;
    const preset = await rpc.preset.create("Rpc Preset");
    await preset.update({
      aiModel: "pluginmodel:::demo",
      temperature: 85,
      maxContext: 4096,
    });

    resetRpcCount();
    const initial = await rpc.preset.read(preset.id, "name", "aiModel", "temperature");
    expect(initial).toEqual({ name: "Rpc Preset", aiModel: "pluginmodel:::demo", temperature: 85 });
    expect(getRpcCount()).toBe(1);

    expect(await rpc.preset.read(preset.id, "aiModel")).toEqual({ aiModel: "pluginmodel:::demo" });
    expect(getRpcCount()).toBe(1);

    const extended = await rpc.preset.read(preset.id, "aiModel", "maxContext");
    expect(extended).toEqual({ aiModel: "pluginmodel:::demo", maxContext: 4096 });
    expect(getRpcCount()).toBe(2);

    resetRpcCount();
    await rpc.preset.update(preset.id, { temperature: 65 });
    expect(getRpcCount()).toBe(1);
    expect(await rpc.preset.read(preset.id, "aiModel", "temperature")).toEqual({
      aiModel: "pluginmodel:::demo",
      temperature: 65,
    });
    expect(getRpcCount()).toBe(1);
  } finally {
    await closeRpcPair(pair);
  }
}

/**
 * Verifies `invalidateReadCache("character", "lastInteraction")` keeps unrelated character fields warm.
 * `invalidateReadCache("character", "lastInteraction")`가 무관한 캐릭터 필드를 유지하는지 검증한다.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyLastInteractionInvalidation(
  driver: StorageTestDriver,
): Promise<void> {
  const pair = await openRpcPair(driver);
  try {
    const { rpc, getRpcCount, resetRpcCount } = pair;
    const char = await rpc.character.create("Touch RPC Hero");
    await char.update({ desc: "Kept warm", lastInteraction: 100 });

    resetRpcCount();
    expect(await rpc.character.read(char.id, "name", "desc", "lastInteraction")).toEqual({
      name: "Touch RPC Hero",
      desc: "Kept warm",
      lastInteraction: 100,
    });
    expect(getRpcCount()).toBe(1);

    await rpc.character.update(char.id, { lastInteraction: 200 });
    rpc.invalidateReadCache("character", "lastInteraction");
    resetRpcCount();

    expect(await rpc.character.read(char.id, "name", "desc")).toEqual({
      name: "Touch RPC Hero",
      desc: "Kept warm",
    });
    expect(getRpcCount()).toBe(0);

    expect(await rpc.character.read(char.id, "lastInteraction")).toEqual({
      lastInteraction: 200,
    });
    expect(getRpcCount()).toBe(1);
  } finally {
    await closeRpcPair(pair);
  }
}

/**
 * Verifies wrapping `RpcSqlStorage` via `sqlStorageFactory` disables duplicate
 * inner RPC caching for domains owned by `StorageReadCacheContext` while
 * keeping single-layer hits and RPC-only domain caching intact.
 * `sqlStorageFactory`로 `RpcSqlStorage`를 감쌀 때 `StorageReadCacheContext`가
 * 담당하는 도메인의 내부 중복 캐시가 비활성화되면서 단일 계층 캐시 적중과
 * RPC 전용 도메인 캐싱은 유지되는지 검증함.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyNoDoubleCacheWhenWrapped(
  driver: StorageTestDriver,
): Promise<void> {
  const pair = await openRpcPair(driver);
  try {
    const { rpc, getRpcCount, resetRpcCount } = pair;
    setSqlStorageForTesting(rpc);
    const wrapped = await getSqlStorage();

    const preset = await wrapped.preset.create("Single Layer Preset");
    await preset.update({ aiModel: "custom", maxContext: 8192 });
    const char = await wrapped.character.create("Single Layer Hero");
    await char.update({ desc: "No duplicate cache" });
    const chat = await wrapped.chat.create(char.id, "Main Chat");
    await wrapped.setting.set("theme", "dark");

    resetRpcCount();
    expect(await wrapped.preset.read(preset.id, "aiModel", "maxContext")).toEqual({
      aiModel: "custom",
      maxContext: 8192,
    });
    expect(await wrapped.character.read(char.id, "name", "desc")).toEqual({
      name: "Single Layer Hero",
      desc: "No duplicate cache",
    });
    expect(await wrapped.chat.read(chat.id, "name")).toEqual({
      name: "Main Chat",
    });
    expect(await wrapped.setting.get("theme")).toBe("dark");

    // Inner RPC caches must retain zero duplicate entries for outer-cached domains.
    expect(rpc.getInternalCacheEntryCounts()).toEqual({
      coalescer: 0,
      recordFields: 0,
      settings: 0,
    });

    // Repeated subset reads are served from the single outer cache with 0 RPCs.
    resetRpcCount();
    expect(await wrapped.preset.read(preset.id, "aiModel")).toEqual({
      aiModel: "custom",
    });
    expect(await wrapped.character.read(char.id, "desc")).toEqual({
      desc: "No duplicate cache",
    });
    expect(await wrapped.chat.read(chat.id, "name")).toEqual({
      name: "Main Chat",
    });
    expect(await wrapped.setting.get("theme")).toBe("dark");
    expect(getRpcCount()).toBe(0);

    // Domains not wrapped by StorageReadCacheContext (e.g. group) still use RPC cache.
    const group = await wrapped.group.create("Party");
    resetRpcCount();
    expect(await wrapped.group.read(group.id, "name")).toEqual({
      name: "Party",
    });
    expect(rpc.getInternalCacheEntryCounts().recordFields).toBe(1);
    expect(await wrapped.group.read(group.id, "name")).toEqual({
      name: "Party",
    });
    expect(getRpcCount()).toBe(1);
  } finally {
    setSqlStorageForTesting(null);
    await closeRpcPair(pair);
  }
}

describeSqlStorage("RPC preset field cache & lastInteraction invalidation", (driver) => {
  test("shares per-preset field cache across overlapping subsets and write-through patches", () =>
    verifyPresetFieldCache(driver));
  test("preserves unrelated cached character fields when invalidating lastInteraction", () =>
    verifyLastInteractionInvalidation(driver));
  test("disables duplicate inner RPC caches when wrapped by StorageReadCacheContext", () =>
    verifyNoDoubleCacheWhenWrapped(driver));
});
