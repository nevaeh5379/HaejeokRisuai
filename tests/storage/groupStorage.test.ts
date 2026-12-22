// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";

describe("ISqlStorage.group (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function openStorage(): Promise<SqliteStorage> {
    const dir = mkdtempSync(join(tmpdir(), "risuai-group-test-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const storage = new SqliteStorage(executor, "node-sqlite");
    await storage.init();
    return storage;
  }

  test("creates, loads, reads, updates, and isolates group chats from characters", async () => {
    const storage = await openStorage();
    try {
      const memberA = await storage.character.create("Alice");
      const memberB = await storage.character.create("Bob");
      const group = await storage.group.create("Tea Party");

      expect(await storage.character.count()).toBe(3);
      const list = await storage.character.list({ offset: 0, limit: 10 });
      const listedGroup = list.find((item) => item.chaId === group.id);
      expect(listedGroup?.type).toBe("group");
      expect(listedGroup?.name).toBe("Tea Party");

      // Domain isolation: group ID is rejected by character domain, and character ID is rejected by group domain.
      await expect(storage.character.load(group.id)).rejects.toThrow();
      await expect(storage.character.read(group.id, "name")).rejects.toThrow();
      await expect(storage.group.load(memberA.id)).rejects.toThrow();
      await expect(storage.group.read(memberA.id, "name")).rejects.toThrow();

      // Default field projection
      const initial = await group.read(
        "chaId",
        "type",
        "name",
        "viewScreen",
        "characters",
        "characterTalks",
        "characterActive",
        "autoMode",
        "useCharacterLore",
      );
      expect(initial).toEqual({
        chaId: group.id,
        type: "group",
        name: "Tea Party",
        viewScreen: "none",
        characters: [],
        characterTalks: [],
        characterActive: [],
        autoMode: false,
        useCharacterLore: false,
      });

      // Update group-specific fields including viewScreen values unique to groupChat
      await group.update({
        name: "Grand Tea Party",
        viewScreen: "multiple",
        characters: [memberA.id, memberB.id],
        characterTalks: [0.7, 0.3],
        characterActive: [true, false],
        autoMode: true,
        useCharacterLore: true,
        orderByOrder: true,
        oneAtTime: false,
        suggestMessages: ["Hello", "Continue"],
      });

      const updated = await storage.group.read(
        group.id,
        "name",
        "viewScreen",
        "characters",
        "characterTalks",
        "characterActive",
        "autoMode",
        "useCharacterLore",
        "orderByOrder",
        "oneAtTime",
        "suggestMessages",
      );
      expect(updated).toEqual({
        name: "Grand Tea Party",
        viewScreen: "multiple",
        characters: [memberA.id, memberB.id],
        characterTalks: [0.7, 0.3],
        characterActive: [true, false],
        autoMode: true,
        useCharacterLore: true,
        orderByOrder: true,
        oneAtTime: false,
        suggestMessages: ["Hello", "Continue"],
      });

      // Partial update preserves unspecified fields
      await storage.group.update(group.id, {
        viewScreen: "emp",
        characterActive: [true, true],
      });
      const afterPartial = await group.read(
        "viewScreen",
        "characters",
        "characterTalks",
        "characterActive",
      );
      expect(afterPartial).toEqual({
        viewScreen: "emp",
        characters: [memberA.id, memberB.id],
        characterTalks: [0.7, 0.3],
        characterActive: [true, true],
      });

      // Batch readMany omits character IDs and missing IDs
      const batch = await storage.group.readMany(
        [memberA.id, group.id, "missing-id"],
        ["name", "type", "characters"],
      );
      expect(batch).toEqual([
        {
          chaId: group.id,
          name: "Grand Tea Party",
          type: "group",
          characters: [memberA.id, memberB.id],
        },
      ]);

      // Immutable type and unknown field validation
      await expect(
        storage.group.update(group.id, { type: "character" as "group" }),
      ).rejects.toThrow(TypeError);

      // Group chats integrate with chat and message domains
      const chat = await storage.chat.create(group.id, "Session 1");
      const chats = await storage.chat.list(group.id);
      expect(chats.map((c) => c.id)).toContain(chat.id);
    } finally {
      await storage.close();
    }
  });
});
