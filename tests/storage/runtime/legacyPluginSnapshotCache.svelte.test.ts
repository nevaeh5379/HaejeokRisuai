import { afterEach, describe, expect, test, vi } from "vitest";
import { openInMemorySqlStorage } from "../helpers/sqliteStorage.ts";
import {
  clearActiveSelection,
  selectCharacter,
  selectChat,
} from "src/ts/storage/sql/activeSelection.svelte";
import {
  getSqlStorage,
  resetSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import {
  getCharacterSnapshotCacheMeta,
  getChatSnapshotCacheMeta,
  invalidateLegacySnapshotCache,
  loadCharacterSnapshot,
} from "src/ts/plugins/legacyStorageBridge";
import {
  getCurrentCharacterIndex,
  getCurrentChatIndex,
  getPluginCharacter,
  loadPluginCharacter,
  loadPluginChat,
} from "src/ts/plugins/apiV3/host/data.svelte";

afterEach(() => {
  invalidateLegacySnapshotCache();
  clearActiveSelection();
  resetSqlStorage();
});

describe("Plugin V3 legacy character/chat snapshot cache", () => {
  test("reuses cached character, chat, and index order across repeated calls while reflecting room switches immediately", async () => {
    const handle = await openInMemorySqlStorage();
    try {
      setSqlStorageForTesting(handle.storage);
      const sql = await getSqlStorage();
      const char = await sql.character.create("Anchan Target");
      const chat0 = await sql.chat.create(char.id, "Room 0");
      const chat1 = await sql.chat.create(char.id, "Room 1");
      await sql.message.save(chat0.id, {
        chatId: "m0",
        role: "user",
        data: "hello room 0",
        position: 0,
      });
      await sql.message.save(chat1.id, {
        chatId: "m1",
        role: "user",
        data: "hello room 1",
        position: 0,
      });

      selectCharacter(char.id, chat0.id);
      invalidateLegacySnapshotCache();

      const charReadSpy = vi.spyOn(sql.character, "read");
      const messageListManySpy = vi.spyOn(sql.message, "listMany");
      const messageListSpy = vi.spyOn(sql.message, "list");
      const chatListSpy = vi.spyOn(sql.chat, "list");

      const firstChar = await getPluginCharacter();
      expect(firstChar?.chaId).toBe(char.id);
      expect(firstChar?.chatPage).toBe(0);
      expect(firstChar?.chats.map((c) => c.id)).toEqual([chat0.id, chat1.id]);

      // Repeated reads (as done by anchan-cache-guard's readRequestRoom) hit cache.
      const secondChar = await getPluginCharacter();
      const indexedChar = await loadPluginCharacter(0);
      const fetchedChat0 = await loadPluginChat(0, 0);
      const fetchedChat1 = await loadPluginChat(0, 1);

      expect(secondChar?.chaId).toBe(char.id);
      expect(indexedChar?.chaId).toBe(char.id);
      expect(fetchedChat0?.id).toBe(chat0.id);
      expect(fetchedChat0?.message[0]?.data).toBe("hello room 0");
      expect(fetchedChat1?.id).toBe(chat1.id);
      expect(fetchedChat1?.message[0]?.data).toBe("hello room 1");

      expect(charReadSpy).toHaveBeenCalledTimes(1);
      expect(messageListManySpy).toHaveBeenCalledTimes(1);
      expect(messageListSpy).toHaveBeenCalledTimes(0);

      // Room switch reflects immediately on chatPage and getCurrentChatIndex without SQL re-read.
      expect(await getCurrentCharacterIndex()).toBe(0);
      expect(await getCurrentChatIndex()).toBe(0);
      const chatListCallsAfterIndexPrime = chatListSpy.mock.calls.length;

      selectChat(chat1.id);
      expect(await getCurrentChatIndex()).toBe(1);
      const afterSwitch = await getPluginCharacter();
      expect(afterSwitch?.chatPage).toBe(1);
      expect(charReadSpy).toHaveBeenCalledTimes(1);
      expect(messageListManySpy).toHaveBeenCalledTimes(1);
      expect(chatListSpy).toHaveBeenCalledTimes(chatListCallsAfterIndexPrime);
    } finally {
      await handle.close();
    }
  });

  test("invalidates cached character snapshot immediately on message edits but preserves it across unrelated setting writes", async () => {
    const handle = await openInMemorySqlStorage();
    try {
      setSqlStorageForTesting(handle.storage);
      const sql = await getSqlStorage();
      const char = await sql.character.create("Editable Char");
      const chat = await sql.chat.create(char.id, "Main Room");
      await sql.message.save(chat.id, {
        chatId: "msg-1",
        role: "user",
        data: "before edit",
        position: 0,
      });

      selectCharacter(char.id, chat.id);
      invalidateLegacySnapshotCache();

      const messageListManySpy = vi.spyOn(sql.message, "listMany");

      const initial = await getPluginCharacter();
      expect(initial?.chats[0]?.message[0]?.data).toBe("before edit");
      expect(messageListManySpy).toHaveBeenCalledTimes(1);

      // Unrelated setting write should not flush per-character snapshot cache.
      await sql.setting.set("theme", "dark");
      const afterSetting = await getPluginCharacter();
      expect(afterSetting?.chats[0]?.message[0]?.data).toBe("before edit");
      expect(messageListManySpy).toHaveBeenCalledTimes(1);

      // Message edit must refresh ONLY the edited chat without re-reading all chats via listMany.
      const messageListSpy = vi.spyOn(sql.message, "list");
      const metaBefore = await getCharacterSnapshotCacheMeta(char.id);
      expect(metaBefore).not.toBeNull();

      await sql.message.save(chat.id, {
        chatId: "msg-1",
        role: "user",
        data: "after edit",
        position: 0,
      });
      // While dirty, cache meta returns null so iframe bridge fetches the updated snapshot.
      expect(await getCharacterSnapshotCacheMeta(char.id)).toBeNull();

      const afterMessageEdit = await getPluginCharacter();
      expect(afterMessageEdit?.chats[0]?.message[0]?.data).toBe("after edit");
      expect(messageListManySpy).toHaveBeenCalledTimes(1);
      expect(messageListSpy).toHaveBeenCalledTimes(1);

      const metaAfter = await getCharacterSnapshotCacheMeta(char.id);
      expect(metaAfter).not.toBeNull();
      expect(metaAfter?.snapshotKey).not.toBe(metaBefore?.snapshotKey);

      const chatMeta = await getChatSnapshotCacheMeta(0, 0);
      expect(chatMeta?.charSnapshotKey).toBe(metaAfter?.snapshotKey);
      expect(chatMeta?.chatIndex).toBe(0);

      // Non-plugin loadCharacterSnapshot returns a cloned object so caller mutations cannot corrupt cache.
      const mutable = await loadCharacterSnapshot(char.id);
      expect(mutable).not.toBeNull();
      if (mutable) {
        mutable.name = "Mutated In Caller";
      }
      const cachedAgain = await getPluginCharacter();
      expect(cachedAgain?.name).toBe("Editable Char");
      expect(messageListManySpy).toHaveBeenCalledTimes(1);
    } finally {
      await handle.close();
    }
  });
});
