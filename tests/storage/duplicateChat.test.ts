import { expect, test } from "vitest";
import {
  describeSqlStorage,
  withSqlStorage,
  type StorageTestDriver,
} from "./helpers/storageDrivers.ts";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import {
  activeSelection,
  selectCharacter,
  selectChat,
} from "src/ts/storage/sql/activeSelection.svelte";
import { duplicateChat } from "src/ts/process/chat/io";

/**
 * Verifies duplicating a non-zero chat with `selectNew: true` places the copy at top.
 * `selectNew: true`로 0이 아닌 인덱스의 채팅을 복제할 때 최상단에 삽입되는지 검증함.
 */
async function verifyDuplicateSelectNewAtTop(
  driver: StorageTestDriver,
): Promise<void> {
  await withSqlStorage(driver, async (storage) => {
    setSqlStorageForTesting(storage);
    try {
      const char = await storage.character.create("Alice");
      const chatA = await storage.chat.create(char.id, "Chat A", 0);
      const chatB = await storage.chat.create(char.id, "Chat B", 1);
      const chatC = await storage.chat.create(char.id, "Chat C", 2);
      await storage.chat.update(chatB.id, { note: "Keep this note" });
      await storage.message.save(chatB.id, {
        role: "user",
        data: "Hello from B",
        chatId: "msg-b-1",
        position: 0,
      });

      selectCharacter(char.id);
      selectChat(chatB.id);

      const duplicated = await duplicateChat(char.id, chatB.id, { selectNew: true });
      expect(duplicated).not.toBeNull();
      expect(duplicated?.name).toBe("Chat B (Copy)");
      expect(duplicated?.note).toBe("Keep this note");
      expect(activeSelection.chatId).toBe(duplicated?.id);

      const listed = await storage.chat.list(char.id);
      expect(listed.map((c) => c.id)).toEqual([
        duplicated?.id,
        chatA.id,
        chatB.id,
        chatC.id,
      ]);

      const copiedMessages = await storage.message.list(duplicated?.id ?? "", {
        mode: "full",
      });
      expect(copiedMessages).toHaveLength(1);
      expect(copiedMessages[0]?.data).toBe("Hello from B");
      expect(copiedMessages[0]?.chatId).not.toBe("msg-b-1");
    } finally {
      selectCharacter(null);
      setSqlStorageForTesting(null);
    }
  }, "risuai-duplicate-chat-top-");
}

/**
 * Verifies duplicating without `selectNew` inserts right after source even with position gaps.
 * `selectNew` 없이 복제할 때 position 공백이 있어도 원본 바로 아래에 삽입되는지 검증함.
 */
async function verifyDuplicateAfterSourceWithGaps(
  driver: StorageTestDriver,
): Promise<void> {
  await withSqlStorage(driver, async (storage) => {
    setSqlStorageForTesting(storage);
    try {
      const char = await storage.character.create("Bob");
      const chat0 = await storage.chat.create(char.id, "Chat 0", 0);
      const chat1 = await storage.chat.create(char.id, "Chat 1", 1);
      const chat2 = await storage.chat.create(char.id, "Chat 2", 2);
      await storage.chat.delete(chat0.id);

      const duplicated = await duplicateChat(char.id, chat1.id);
      expect(duplicated).not.toBeNull();
      expect(duplicated?.name).toBe("Chat 1 (Copy)");

      const listed = await storage.chat.list(char.id);
      expect(listed.map((c) => c.id)).toEqual([
        chat1.id,
        duplicated?.id,
        chat2.id,
      ]);
    } finally {
      setSqlStorageForTesting(null);
    }
  }, "risuai-duplicate-chat-after-");
}

/**
 * Verifies missing, empty, or mismatched IDs return `null`.
 * 없거나 비어 있거나 캐릭터가 일치하지 않는 ID 전달 시 `null`을 반환하는지 검증함.
 */
async function verifyDuplicateInvalidIds(
  driver: StorageTestDriver,
): Promise<void> {
  await withSqlStorage(driver, async (storage) => {
    setSqlStorageForTesting(storage);
    try {
      const charA = await storage.character.create("Carol");
      const charB = await storage.character.create("Dave");
      const chat0 = await storage.chat.create(charA.id, "Chat 0", 0);
      expect(await duplicateChat("", chat0.id)).toBeNull();
      expect(await duplicateChat(charA.id, "")).toBeNull();
      expect(await duplicateChat(charA.id, "missing-chat-id")).toBeNull();
      expect(await duplicateChat(charB.id, chat0.id)).toBeNull();
    } finally {
      setSqlStorageForTesting(null);
    }
  }, "risuai-duplicate-chat-invalid-");
}

describeSqlStorage("duplicateChat", (driver) => {
  test("inserts duplicated chat at top when selectNew is true for a non-first chat", () =>
    verifyDuplicateSelectNewAtTop(driver));

  test("inserts duplicated chat right after source when selectNew is omitted, even with position gaps", () =>
    verifyDuplicateAfterSourceWithGaps(driver));

  test("returns null for empty, missing, or mismatched IDs", () =>
    verifyDuplicateInvalidIds(driver));
});
