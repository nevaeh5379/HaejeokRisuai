// @vitest-environment node

import { expect, test } from "vitest";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { createBackendApiRouter } from "../../backend/api/router.ts";
import { RpcSqlStorage } from "../../frontend/api/rpcSqlStorage.ts";
import { DBCache } from "../../frontend/ts/storage/sql/dbCache.ts";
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
        const url = typeof path === "string" ? path : path instanceof URL ? path.toString() : path.url;
        if (url.startsWith("/api/v1/trpc")) {
          rpcCount += 1;
        }
        return router.fetch(new Request(`http://localhost${url}`, init));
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

    await cached.message.create(chat.id, {
      illustrations: [],
      role: "user",
      data: "Ping",
      saying: "",
      chatId: "msg-date-1",
      time: Date.now(),
      generationInfo: {},
      promptInfo: {},
      name: "",
      otherUser: false,
      disabled: false,
      isComment: false,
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

/**
 * Verifies `chat.update` with `undefined` (omitted) fields evicts rather than
 * caching `undefined` over the stored value.
 * `chat.update`에 생략 의미의 `undefined`가 전달될 때 저장된 값 위에
 * `undefined`를 캐시하지 않고 제거 후 다시 읽는지 검증함.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyOmittedUndefinedPatchReloads(
  driver: StorageTestDriver,
): Promise<void> {
  await withSqlStorage(
    driver,
    async (storage) => {
      setSqlStorageForTesting(storage);
      try {
        const cached = await getSqlStorage();
        const char = await cached.character.create("Chat Omission Hero");
        const chat = await cached.chat.create(char.id, "Initial");
        await cached.chat.update(chat.id, { name: "Working" });
        expect((await cached.chat.read(chat.id, "name")).name).toBe("Working");

        await cached.chat.update(chat.id, { name: undefined });
        expect((await cached.chat.read(chat.id, "name")).name).toBe("Working");
      } finally {
        setSqlStorageForTesting(null);
      }
    },
    "risuai-omitted-patch-",
  );
}

/**
 * Verifies independent mutations completing during a pending write-through
 * update are not suppressed by `storageReadCaches`.
 * write-through 업데이트가 대기 중인 동안 완료된 독립 변경의 무효화 알림이
 * `storageReadCaches`에서 억제되지 않는지 검증함.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyConcurrentActivePresetInvalidation(
  driver: StorageTestDriver,
): Promise<void> {
  await withSqlStorage(
    driver,
    async (storage) => {
      let releaseUpdate: (() => void) | null = null;
      const updateStarted = new Promise<void>((resolve) => {
        const originalUpdate = storage.preset.update.bind(storage.preset);
        storage.preset.update = async (id, patch) => {
          resolve();
          await new Promise<void>((done) => {
            releaseUpdate = done;
          });
          await originalUpdate(id, patch);
        };
      });

      setSqlStorageForTesting(storage);
      try {
        const cached = await getSqlStorage();
        const presetA = await cached.preset.create("Preset A");
        const presetB = await cached.preset.create("Preset B");
        await cached.preset.active.set(presetA.id);
        expect((await cached.preset.active.get())?.id).toBe(presetA.id);

        const pendingUpdate = cached.preset.update(presetA.id, {
          temperature: 77,
        });
        await updateStarted;

        await cached.preset.active.set(presetB.id);
        releaseUpdate?.();
        await pendingUpdate;

        expect((await cached.preset.active.get())?.id).toBe(presetB.id);
      } finally {
        releaseUpdate?.();
        setSqlStorageForTesting(null);
      }
    },
    "risuai-concurrent-preset-",
  );
}

/**
 * Verifies group membership patches invalidate all coupled member arrays
 * (`characters`, `characterTalks`, `characterActive`) while unrelated patches
 * keep member arrays cached.
 * 그룹 멤버십 패치가 연동된 세 배열(`characters`, `characterTalks`,
 * `characterActive`)을 모두 무효화하고 무관한 패치는 캐시를 유지하는지 검증함.
 *
 * @param driver - Storage test driver. 저장소 테스트 드라이버.
 */
async function verifyGroupMembershipInvalidation(
  driver: StorageTestDriver,
): Promise<void> {
  await withRpcHarness(driver, async ({ rpc, getRpcCount, resetRpcCount }) => {
    setSqlStorageForTesting(rpc);
    const cached = await getSqlStorage();
    const c1 = await cached.character.create("Member One");
    const c2 = await cached.character.create("Member Two");
    const group = await cached.group.create("Party");
    await cached.group.update(group.id, {
      characters: [c1.id, c2.id],
      characterTalks: [1, 2],
      characterActive: [true, false],
    });

    const initial = await cached.group.read(
      group.id,
      "name",
      "characters",
      "characterTalks",
      "characterActive",
    );
    expect(initial.characters).toEqual([c1.id, c2.id]);
    expect(initial.characterTalks).toEqual([1, 2]);
    expect(initial.characterActive).toEqual([true, false]);

    await cached.group.update(group.id, { characters: [c1.id] });
    const shrunk = await cached.group.read(
      group.id,
      "characters",
      "characterTalks",
      "characterActive",
    );
    expect(shrunk.characters).toEqual([c1.id]);
    expect(shrunk.characterTalks).toEqual([1]);
    expect(shrunk.characterActive).toEqual([true]);

    resetRpcCount();
    await cached.group.update(group.id, { name: "Solo Party" });
    expect(getRpcCount()).toBe(1);
    const renamed = await cached.group.read(
      group.id,
      "name",
      "characters",
      "characterTalks",
    );
    expect(renamed.name).toBe("Solo Party");
    expect(renamed.characters).toEqual([c1.id]);
    expect(renamed.characterTalks).toEqual([1]);
    expect(getRpcCount()).toBe(1);
  });
}

/**
 * Verifies `DBCacheFields` attaches rejection handlers to both in-flight and
 * missing field promises simultaneously via `Promise.all`.
 * `DBCacheFields`가 진행 중 필드와 누락 필드 프로미스 모두에 `Promise.all`로
 * 거부 핸들러를 즉시 연결하는지 검증함.
 */
async function verifyDualRejectionHandled(): Promise<void> {
  let unhandledCount = 0;
  const onUnhandled = () => {
    unhandledCount += 1;
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    let failFirst: ((error: Error) => void) | null = null;
    let calls = 0;
    const cache = new DBCache({ maxEntries: 16 });
    const fields = cache.fields<{ a: string; b: string }>({
      namespace: "dual",
      load: (_id, keys) => {
        calls += 1;
        if (calls === 1) {
          return new Promise<Partial<{ a: string; b: string }>>((_, reject) => {
            failFirst = reject;
          });
        }
        return Promise.reject(new Error(`missing failed: ${keys.join(",")}`));
      },
    });

    const first = fields.readPartial("r1", ["a"]);
    await Promise.resolve();
    const second = fields.readPartial("r1", ["a", "b"]);
    await Promise.resolve();
    failFirst?.(new Error("in-flight failed"));

    await expect(first).rejects.toThrow("in-flight failed");
    await expect(second).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unhandledCount).toBe(0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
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
  test("evicts omitted undefined patch values instead of caching undefined", () =>
    verifyOmittedUndefinedPatchReloads(driver));
  test("preserves independent preset.active invalidation during pending preset.update", () =>
    verifyConcurrentActivePresetInvalidation(driver));
  test("invalidates coupled group membership arrays on partial membership update", () =>
    verifyGroupMembershipInvalidation(driver));
  test("handles simultaneous in-flight and missing field rejections without unhandledRejection", () =>
    verifyDualRejectionHandled());
});
