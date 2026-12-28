// @vitest-environment node

import { expect, test } from "vitest";
import { createBackendApiRouter } from "../../../backend/api/router.ts";
import { RpcSqlStorage } from "../../../frontend/api/rpcSqlStorage.ts";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "../../../frontend/ts/storage/sql/sqlStorageFactory.ts";
import { notifyDomainKeyChanged } from "../../../frontend/ts/storage/sql/storageEvents.svelte.ts";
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
  setSqlStorageForTesting(null);
  try {
    await pair.rpc.close();
  } finally {
    await pair.handle.close();
  }
}

/**
 * Verifies preset field-level caching, missing-field merging, and write-through patches
 * through the single unified `DBCache` wrapping `RpcSqlStorage`.
 * `RpcSqlStorage`를 감싼 단일 통합 `DBCache`를 통해 프리셋 필드 단위 캐싱,
 * 누락 필드 병합, write-through 패치를 검증한다.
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
    setSqlStorageForTesting(rpc);
    const cached = await getSqlStorage();

    resetRpcCount();
    const initial = await cached.preset.read(preset.id, "name", "aiModel", "temperature");
    expect(initial).toEqual({
      name: "Rpc Preset",
      aiModel: "pluginmodel:::demo",
      temperature: 85,
    });
    expect(getRpcCount()).toBe(1);

    expect(await cached.preset.read(preset.id, "aiModel")).toEqual({
      aiModel: "pluginmodel:::demo",
    });
    expect(getRpcCount()).toBe(1);

    const extended = await cached.preset.read(preset.id, "aiModel", "maxContext");
    expect(extended).toEqual({ aiModel: "pluginmodel:::demo", maxContext: 4096 });
    expect(getRpcCount()).toBe(2);

    resetRpcCount();
    await cached.preset.update(preset.id, { temperature: 65 });
    expect(getRpcCount()).toBe(1);
    expect(await cached.preset.read(preset.id, "aiModel", "temperature")).toEqual({
      aiModel: "pluginmodel:::demo",
      temperature: 65,
    });
    expect(getRpcCount()).toBe(1);
  } finally {
    await closeRpcPair(pair);
  }
}

/**
 * Verifies `lastInteraction` invalidation keeps unrelated character fields warm
 * in `DBCache` while refreshing only `lastInteraction`.
 * `lastInteraction` 무효화 시 `DBCache`에서 무관한 캐릭터 필드는 유지하고
 * `lastInteraction`만 갱신하는지 검증한다.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyLastInteractionInvalidation(
  driver: StorageTestDriver,
): Promise<void> {
  const pair = await openRpcPair(driver);
  try {
    const { rpc, getRpcCount, resetRpcCount } = pair;
    setSqlStorageForTesting(rpc);
    const cached = await getSqlStorage();
    const char = await cached.character.create("Touch RPC Hero");
    await char.update({ desc: "Kept warm", lastInteraction: 100 });

    resetRpcCount();
    expect(await cached.character.read(char.id, "name", "desc", "lastInteraction")).toEqual({
      name: "Touch RPC Hero",
      desc: "Kept warm",
      lastInteraction: 100,
    });
    expect(getRpcCount()).toBe(1);

    // Simulate an external touch (e.g. realtime sync) invalidating only lastInteraction.
    await pair.handle.storage.character.update(char.id, { lastInteraction: 200 });
    notifyDomainKeyChanged("character", "lastInteraction");
    resetRpcCount();

    expect(await cached.character.read(char.id, "name", "desc")).toEqual({
      name: "Touch RPC Hero",
      desc: "Kept warm",
    });
    expect(getRpcCount()).toBe(0);

    expect(await cached.character.read(char.id, "lastInteraction")).toEqual({
      lastInteraction: 200,
    });
    expect(getRpcCount()).toBe(1);
  } finally {
    await closeRpcPair(pair);
  }
}

/**
 * Verifies `RpcSqlStorage` itself retains no duplicate read cache so all caching
 * is owned solely by `DBCache` across platforms.
 * `RpcSqlStorage` 자체가 중복 읽기 캐시를 보관하지 않아 모든 플랫폼에서
 * `DBCache`만 단독으로 캐싱을 담당함을 검증함.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyRpcTransportHasNoDuplicateCache(
  driver: StorageTestDriver,
): Promise<void> {
  const pair = await openRpcPair(driver);
  try {
    const { rpc, getRpcCount, resetRpcCount } = pair;
    const preset = await rpc.preset.create("Transport Preset");
    await rpc.setting.set("theme", "dark");

    resetRpcCount();
    await rpc.preset.read(preset.id, "name");
    await rpc.preset.read(preset.id, "name");
    await rpc.setting.get("theme");
    await rpc.setting.get("theme");
    expect(getRpcCount()).toBe(4);
  } finally {
    await closeRpcPair(pair);
  }
}

describeSqlStorage("Unified DBCache over RPC transport", (driver) => {
  test("shares preset field cache across subsets and write-through patches", () =>
    verifyPresetFieldCache(driver));
  test("preserves unrelated cached character fields when invalidating lastInteraction", () =>
    verifyLastInteractionInvalidation(driver));
  test("keeps RpcSqlStorage cache-free so DBCache is the sole cache layer", () =>
    verifyRpcTransportHasNoDuplicateCache(driver));
});
