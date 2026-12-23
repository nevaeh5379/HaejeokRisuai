// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";

const tempDirs: string[] = [];

async function openStorage(): Promise<SqliteStorage> {
  const dir = mkdtempSync(join(tmpdir(), "risuai-char-delete-test-"));
  tempDirs.push(dir);
  const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  return storage;
}

describe("ISqlStorage character/group permanent delete (real SQLite)", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("permanently deletes a trashed character and cascades its chats", async () => {
    const storage = await openStorage();
    try {
      const alice = await storage.character.create("Alice");
      const bob = await storage.character.create("Bob");
      const chat = await storage.chat.create(alice.id, "Session 1");

      await storage.character.update(alice.id, { trashTime: Date.now() });
      expect(await storage.character.count()).toBe(2);

      const revisionBefore = storage.getRevision();
      await storage.character.delete(alice.id);

      expect(storage.getRevision()).toBeGreaterThan(revisionBefore);
      expect(await storage.character.count()).toBe(1);
      const remaining = await storage.character.list({ offset: 0, limit: 10 });
      expect(remaining.map((item) => item.chaId)).toEqual([bob.id]);
      await expect(storage.character.load(alice.id)).rejects.toThrow();
      await expect(storage.chat.load(chat.id)).rejects.toThrow();
      expect(await storage.chat.count(alice.id)).toBe(0);
      await expect(storage.character.delete(alice.id)).rejects.toThrow();
    } finally {
      await storage.close();
    }
  });

  test("permanently deletes a trashed group and enforces domain isolation", async () => {
    const storage = await openStorage();
    try {
      const alice = await storage.character.create("Alice");
      const group = await storage.group.create("Tea Party");
      const groupChat = await storage.chat.create(group.id, "Group Session");

      await storage.group.update(group.id, { trashTime: Date.now() });
      await expect(storage.character.delete(group.id)).rejects.toThrow();
      await expect(storage.group.delete(alice.id)).rejects.toThrow();
      expect(await storage.character.count()).toBe(2);

      const revisionBefore = storage.getRevision();
      await storage.group.delete(group.id);

      expect(storage.getRevision()).toBeGreaterThan(revisionBefore);
      expect(await storage.character.count()).toBe(1);
      const remaining = await storage.character.list({ offset: 0, limit: 10 });
      expect(remaining.map((item) => item.chaId)).toEqual([alice.id]);
      await expect(storage.group.load(group.id)).rejects.toThrow();
      await expect(storage.chat.load(groupChat.id)).rejects.toThrow();
      await expect(storage.group.delete(group.id)).rejects.toThrow();
    } finally {
      await storage.close();
    }
  });
});

describe("ISqlStorage chat.listRecent trashTime filtering (real SQLite)", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("excludes trashed characters and includes restored characters with trashTime 0", async () => {
    const storage = await openStorage();
    try {
      const alice = await storage.character.create("Alice");
      await storage.chat.create(alice.id, "Session 1");

      expect((await storage.chat.listRecent(10)).map((c) => c.characterId)).toEqual([
        alice.id,
      ]);

      await storage.character.update(alice.id, { trashTime: Date.now() });
      expect(await storage.chat.listRecent(10)).toEqual([]);

      await storage.character.update(alice.id, { trashTime: 0 });
      expect((await storage.chat.listRecent(10)).map((c) => c.characterId)).toEqual([
        alice.id,
      ]);
    } finally {
      await storage.close();
    }
  });
});
