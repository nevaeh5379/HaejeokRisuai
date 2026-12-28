// @vitest-environment node

import { expect, test } from "vitest";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { createBackendApiRouter } from "../../backend/api/router.ts";
import { RpcSqlStorage } from "../../frontend/api/rpcSqlStorage.ts";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "../../frontend/ts/storage/sql/sqlStorageFactory.ts";
import { notifyDomainKeysChanged } from "../../frontend/ts/storage/sql/storageEvents.svelte.ts";
import { StorageDriverRegistry } from "../../shared/storage/src/driverSpi.ts";
import {
  describeSqlStorage,
  withSqlStorage,
  type StorageTestDriver,
} from "./helpers/storageDrivers.ts";

interface RpcHarness {
  backingStorage: ISqlStorage;
  rpc: RpcSqlStorage;
  getRpcCount: () => number;
  resetRpcCount: () => void;
}

/**
 * Runs a test callback with an `RpcSqlStorage` connected to a real `ISqlStorage`
 * through `BackendApiRouter`, ensuring clean teardown via `withSqlStorage`.
 * `withSqlStorage`를 통해 `BackendApiRouter`로 실제 `ISqlStorage`에 연결된
 * `RpcSqlStorage`로 테스트 콜백을 실행하고 깔끔한 정리를 보장함.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 * @param fn - Test callback receiving the RPC harness. RPC 하네스를 받는 테스트 콜백.
 */
async function withRpcHarness(
  driver: StorageTestDriver,
  fn: (harness: RpcHarness) => Promise<void>,
): Promise<void> {
  await withSqlStorage(
    driver,
    async (backingStorage) => {
      const router = createBackendApiRouter({
        platform: "node",
        drivers: new StorageDriverRegistry(),
        getStorage: () => backingStorage,
        setStorage: () => {},
      });
      let rpcCount = 0;
      const rpc = new RpcSqlStorage(async (path, init) => {
        if (
          path === "/api/v1/storage/rpc" ||
          path === "/api/v1/storage/rpc/batch"
        ) {
          rpcCount += 1;
        }
        return router.fetch(new Request(`http://localhost${path}`, init));
      }, backingStorage.backendKind);
      await rpc.init();
      rpcCount = 0;
      try {
        await fn({
          backingStorage,
          rpc,
          getRpcCount: () => rpcCount,
          resetRpcCount: () => {
            rpcCount = 0;
          },
        });
      } finally {
        setSqlStorageForTesting(null);
        await rpc.close();
      }
    },
    "risuai-preset-field-cache-",
  );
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
  await withRpcHarness(driver, async ({ rpc, getRpcCount, resetRpcCount }) => {
    const preset = await rpc.preset.create("Rpc Preset");
    await preset.update({
      aiModel: "pluginmodel:::demo",
      temperature: 85,
      maxContext: 4096,
    });
    setSqlStorageForTesting(rpc);
    const cached = await getSqlStorage();

    resetRpcCount();
    const initial = await cached.preset.read(
      preset.id,
      "name",
      "aiModel",
      "temperature",
    );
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
  });
}

/**
 * Verifies single-field invalidation keeps unrelated character fields warm
 * in `DBCache` while refreshing only the invalidated field.
 * 단일 필드 무효화 시 `DBCache`에서 무관한 캐릭터 필드는 유지하고
 * 무효화된 필드만 갱신하는지 검증한다.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifySingleFieldInvalidation(
  driver: StorageTestDriver,
): Promise<void> {
  await withRpcHarness(
    driver,
    async ({ backingStorage, rpc, getRpcCount, resetRpcCount }) => {
      setSqlStorageForTesting(rpc);
      const cached = await getSqlStorage();
      const char = await cached.character.create("Touch RPC Hero");
      await char.update({ desc: "Kept warm", lastInteraction: 100 });

      resetRpcCount();
      expect(
        await cached.character.read(char.id, "name", "desc", "lastInteraction"),
      ).toEqual({
        name: "Touch RPC Hero",
        desc: "Kept warm",
        lastInteraction: 100,
      });
      expect(getRpcCount()).toBe(1);

      // Simulate an external single-field update invalidating only that field.
      // 외부 단일 필드 갱신으로 해당 필드만 무효화되는 상황을 재현함.
      await backingStorage.character.update(char.id, { lastInteraction: 200 });
      notifyDomainKeysChanged("character", "lastInteraction");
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
    },
  );
}

/**
 * Verifies message mutations evict cached `chat:field:lastDate` while keeping
 * unrelated cached chat fields warm.
 * 메시지 변경 시 관련 없는 채팅 필드는 유지하면서 캐시된 `chat:field:lastDate`만
 * 무효화하는지 검증함.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyMessageEvictsChatLastDate(
  driver: StorageTestDriver,
): Promise<void> {
  await withRpcHarness(driver, async ({ rpc, getRpcCount, resetRpcCount }) => {
    setSqlStorageForTesting(rpc);
    const cached = await getSqlStorage();
    const char = await cached.character.create("Message Date Hero");
    const chat = await cached.chat.create(char.id, "Date Chat");

    resetRpcCount();
    await cached.chat.read(chat.id, "name", "lastDate");
    expect(getRpcCount()).toBe(1);

    await cached.message.save(chat.id, {
      role: "user",
      data: "Ping",
      chatId: "msg-date-1",
      position: 0,
    });
    resetRpcCount();

    expect((await cached.chat.read(chat.id, "name")).name).toBe("Date Chat");
    expect(getRpcCount()).toBe(0);

    await cached.chat.read(chat.id, "lastDate");
    expect(getRpcCount()).toBe(1);
  });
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
  await withRpcHarness(driver, async ({ rpc, getRpcCount, resetRpcCount }) => {
    const preset = await rpc.preset.create("Transport Preset");
    await rpc.setting.set("theme", "dark");

    resetRpcCount();
    await rpc.preset.read(preset.id, "name");
    await rpc.preset.read(preset.id, "name");
    await rpc.setting.get("theme");
    await rpc.setting.get("theme");
    expect(getRpcCount()).toBe(4);
  });
}

describeSqlStorage("Unified DBCache over RPC transport", (driver) => {
  test("shares preset field cache across subsets and write-through patches", () =>
    verifyPresetFieldCache(driver));
  test("preserves unrelated cached character fields on single-field invalidation", () =>
    verifySingleFieldInvalidation(driver));
  test("evicts cached chat lastDate when messages change while keeping other fields warm", () =>
    verifyMessageEvictsChatLastDate(driver));
  test("keeps RpcSqlStorage cache-free so DBCache is the sole cache layer", () =>
    verifyRpcTransportHasNoDuplicateCache(driver));
});
