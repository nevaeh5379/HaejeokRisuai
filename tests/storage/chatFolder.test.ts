// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";

describe("ISqlStorage.chat.folder (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function openStorage(): Promise<SqliteStorage> {
    const dir = mkdtempSync(join(tmpdir(), "risuai-chat-folder-test-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const storage = new SqliteStorage(executor, "node-sqlite");
    await storage.init();
    return storage;
  }

  test("supports folder CRUD, reordering, chat folder assignment/unassignment via null, and cascading delete", async () => {
    const storage = await openStorage();
    try {
      const char = await storage.character.create("Alice");
      const chatA = await storage.chat.create(char.id, "Chat A", 0);
      const chatB = await storage.chat.create(char.id, "Chat B", 1);

      const folder1 = await storage.chat.folder.create(char.id, "Folder 1", 0);
      const folder2 = await storage.chat.folder.create(char.id, "Folder 2", 0);
      expect((await storage.chat.folder.list(char.id)).map((f) => f.id)).toEqual([
        folder2.id,
        folder1.id,
      ]);

      await storage.chat.folder.update(char.id, folder1.id, {
        name: "Renamed 1",
        color: "blue",
        folded: true,
      });
      await storage.chat.folder.move(char.id, folder1.id, 0);

      const afterMove = await storage.chat.folder.list(char.id);
      expect(afterMove).toEqual([
        { id: folder1.id, name: "Renamed 1", color: "blue", folded: true },
        { id: folder2.id, name: "Folder 2", folded: false },
      ]);

      // Assign chats to folders
      await storage.chat.update(chatA.id, { folderId: folder1.id });
      await storage.chat.update(chatB.id, { folderId: folder2.id });

      let listed = await storage.chat.list(char.id);
      expect(listed.find((c) => c.id === chatA.id)?.folderId).toBe(folder1.id);
      expect(listed.find((c) => c.id === chatB.id)?.folderId).toBe(folder2.id);

      // Clear folderId using null (survives JSON RPC & Postgres patch encoding)
      await storage.chat.update(chatA.id, { folderId: null });
      listed = await storage.chat.list(char.id);
      expect(listed.find((c) => c.id === chatA.id)?.folderId).toBeUndefined();
      const readA = await storage.chat.read(chatA.id, "folderId");
      expect(readA.folderId).toBeUndefined();

      // Deleting a folder clears folderId on its chats
      await storage.chat.folder.delete(char.id, folder2.id);
      expect((await storage.chat.folder.list(char.id)).map((f) => f.id)).toEqual([
        folder1.id,
      ]);
      listed = await storage.chat.list(char.id);
      expect(listed.find((c) => c.id === chatB.id)?.folderId).toBeUndefined();
      const readB = await storage.chat.read(chatB.id, "folderId");
      expect(readB.folderId).toBeUndefined();
    } finally {
      await storage.close();
    }
  });
});
