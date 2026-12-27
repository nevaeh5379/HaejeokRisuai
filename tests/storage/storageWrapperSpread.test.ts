import { expect, test } from "vitest";
import {
  describeSqlStorage,
  withSqlStorage,
  type StorageTestDriver,
} from "./helpers/storageDrivers.ts";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";

/**
 * Verifies domain read and query methods remain callable after wrapping storage with event and read-cache facades.
 * 이벤트 및 읽기 캐시 파사드로 저장소를 감싼 뒤에도 도메인 읽기/조회 메서드가 정상 호출되는지 검증함.
 *
 * @param driver - Storage driver under test. 테스트 대상 스토리지 드라이버.
 */
async function verifyWrappedDomainMethodsCallable(
  driver: StorageTestDriver,
): Promise<void> {
  await withSqlStorage(driver, async (storage) => {
    setSqlStorageForTesting(storage);
    try {
      const wrapped = await getSqlStorage();
      const char = await wrapped.character.create("Alice");
      const chat = await wrapped.chat.create(char.id, "Chat A", 0);

      const listedChars = await wrapped.character.list({ offset: 0, limit: 10 });
      expect(listedChars.map((item) => item.chaId)).toContain(char.id);
      expect(await wrapped.character.count()).toBeGreaterThanOrEqual(1);

      const chatFields = await wrapped.chat.read(chat.id, "id", "name", "position");
      expect(chatFields.name).toBe("Chat A");
      const readManyChats = await wrapped.chat.readMany([chat.id], ["id", "name"]);
      expect(readManyChats).toHaveLength(1);
      expect(await wrapped.chat.list(char.id)).toHaveLength(1);

      expect(await wrapped.message.list(chat.id, { mode: "full" })).toEqual([]);
      expect(await wrapped.branch.list(chat.id)).toBeInstanceOf(Array);
      expect(await wrapped.setting.keys()).toBeInstanceOf(Array);
      expect(await wrapped.preset.count()).toBeGreaterThanOrEqual(0);
      expect(await wrapped.persona.count()).toBeGreaterThanOrEqual(0);
      expect(await wrapped.module.count()).toBeGreaterThanOrEqual(0);
      expect(await wrapped.lorebook.count()).toBeGreaterThanOrEqual(0);
      expect(await wrapped.script.count()).toBeGreaterThanOrEqual(0);
      expect(await wrapped.authorNote.count()).toBeGreaterThanOrEqual(0);
      expect(await wrapped.pluginCustomStorage.count()).toBeGreaterThanOrEqual(0);
      expect(await wrapped.plugin.loadAll()).toBeInstanceOf(Array);
      expect(await wrapped.prompt.read()).toBeDefined();
    } finally {
      setSqlStorageForTesting(null);
    }
  }, "risuai-wrapped-domain-methods-");
}

describeSqlStorage("sqlStorageFactory wrapped domain methods", (driver) => {
  test("preserves domain methods when wrapped with storage events and read caches", () =>
    verifyWrappedDomainMethodsCallable(driver));
});
