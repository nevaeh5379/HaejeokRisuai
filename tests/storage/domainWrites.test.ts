// @vitest-environment node
import { expect, test } from "vitest";
import {
  describeSqlStorage,
  withSqlStorage,
} from "./helpers/storageDrivers.ts";

describeSqlStorage("domain writes", (driver) => {
  test("creates positioned records and preserves fields in one revision per batch", () =>
    withSqlStorage(driver, async (storage) => {
      const hero = await storage.character.create("Hero", {
        chaId: "hero",
        position: 4,
        desc: "Initial",
        tags: ["one", "two"],
      });
      expect(hero.id).toBe("hero");
      expect(await storage.character.read(hero.id, "desc", "tags")).toEqual({
        desc: "Initial",
        tags: ["one", "two"],
      });
      const before = storage.getRevision();
      await storage.character.createMany([
        { chaId: "second", name: "Second", position: 2 },
        { chaId: "first", name: "First", position: 1 },
      ]);
      expect(storage.getRevision()).toBe(before + 1);
      await storage.group.createMany([
        { chaId: "team", name: "Team", position: 3, characters: ["hero"] },
      ]);
      expect(
        (await storage.character.list({ offset: 0, limit: 4 })).map(
          (item) => item.chaId,
        ),
      ).toEqual(["first", "second", "team", "hero"]);
      const chat = await storage.chat.create(hero.id, "Chat", {
        id: "chat",
        position: 5,
        note: "note",
      });
      expect(await storage.chat.read(chat.id, "note", "position")).toEqual({
        note: "note",
        position: 5,
      });
      await storage.message.createMany([
        {
          chatId: chat.id,
          id: "one",
          position: 0,
          data: { role: "user", data: "hello" },
        },
        {
          chatId: chat.id,
          id: "two",
          position: 1,
          data: { role: "char", data: "reply" },
        },
      ]);
      const stale = storage.getRevision();
      await storage.message.createMany(
        [
          {
            chatId: chat.id,
            id: "one",
            position: 0,
            data: { role: "user", data: "edited" },
          },
        ],
        [{ chatId: chat.id, ids: ["two"] }],
      );
      expect(await storage.message.list(chat.id)).toEqual(["one"]);
      await expect(
        storage.message.update("one", { data: "stale" }, stale),
      ).rejects.toThrow();
      expect(await storage.message.read("one", "data")).toEqual({
        data: "edited",
      });
      const created = await storage.message.create(chat.id, {
        id: "three",
        position: 7,
        role: "char",
        data: "new",
      });
      expect(created).toMatchObject({ chatId: "three", data: "new" });
      await storage.message.update("three", {
        chatId: "three",
        data: "updated",
      });
      expect(await storage.message.read("three", "data")).toEqual({
        data: "updated",
      });
      await expect(
        storage.message.update("three", { chatId: "different" }),
      ).rejects.toThrow("ID mismatch");
      expect(await storage.message.list(chat.id)).toEqual(["one", "three"]);
      const revision = storage.getRevision();
      await expect(
        storage.character.createMany([
          { chaId: "temporary", name: "Temp" },
          { chaId: "hero", name: "Duplicate" },
        ]),
      ).rejects.toThrow();
      expect(storage.getRevision()).toBe(revision);
      await expect(storage.character.load("temporary")).rejects.toThrow();
    }));

  test("creates collections, updates identity-bearing patches and writes key batches", () =>
    withSqlStorage(driver, async (storage) => {
      const preset = await storage.preset.create("Preset", {
        id: "p",
        position: 8,
        temperature: 55,
      });
      expect(
        await storage.preset.read(preset.id, "temperature", "position"),
      ).toEqual({ temperature: 55, position: 8 });
      await storage.preset.update("p", { id: "p", position: 2 });
      expect(await storage.preset.read("p", "position")).toEqual({
        position: 2,
      });
      await storage.module.createMany([
        { name: "Module", id: "m", position: 6, description: "initial" },
      ]);
      expect(await storage.module.read("m")).toMatchObject({
        position: 6,
        description: "initial",
      });
      await storage.module.update("m", { id: "m", position: 3 });
      expect(await storage.module.read("m")).toMatchObject({
        position: 3,
        description: "initial",
      });
      await storage.authorNote.create("Note", {
        id: "n",
        updatedAt: 123,
        content: "body",
      });
      await storage.authorNote.update("n", { id: "n", updatedAt: 456 });
      expect(await storage.authorNote.read("n")).toMatchObject({
        updatedAt: 456,
        content: "body",
      });
      await storage.persona.create("Persona", {
        id: "a",
        personaPrompt: "hello",
      });
      await storage.persona.create("Other", { id: "b", position: 0 });
      await storage.persona.update("a", { id: "a", position: 0 });
      expect(await storage.persona.read("a")).toMatchObject({
        personaPrompt: "hello",
        position: 0,
      });
      const key = crypto.randomUUID();
      const entries = [
        { key, value: "first" },
        { key: crypto.randomUUID(), value: "second" },
      ];
      await storage.pluginCustomStorage.setMany(entries);
      await storage.coldStorage.setMany(entries);
      expect(await storage.pluginCustomStorage.get(key)).toBe("first");
      expect(await storage.coldStorage.get(entries[1].key)).toBe("second");
      await storage.reset();
      expect(await storage.pluginCustomStorage.count()).toBe(0);
      expect(await storage.coldStorage.count()).toBe(0);
      expect(await storage.preset.count()).toBe(0);
    }));

  test("keeps live data when the declared backup is incomplete", () =>
    withSqlStorage(driver, async (storage) => {
      await storage.character.create("Original");
      await storage.restore.begin({ sourceRevision: 3, recordCount: 2 });
      await storage.restore.append([
        { type: "meta", formatVersion: 1, revision: 3 },
      ]);
      await expect(storage.restore.apply()).rejects.toThrow("incomplete");
      expect(await storage.character.count()).toBe(1);
      await storage.restore.abort();
    }));

  test("rejects a mismatched source revision before clearing live data", () =>
    withSqlStorage(driver, async (storage) => {
      await storage.character.create("Original", { chaId: "original" });
      await storage.restore.begin({ sourceRevision: 3, recordCount: 1 });
      await storage.restore.append([
        { type: "meta", formatVersion: 1, revision: 2 },
      ]);
      await expect(storage.restore.apply()).rejects.toThrow("does not match");
      expect(await storage.character.read("original", "name")).toEqual({
        name: "Original",
      });
      await storage.restore.abort();
    }));

  test("restores catalog records, plugin scripts, settings and archives", () =>
    withSqlStorage(driver, async (storage) => {
      const key = crypto.randomUUID();
      await storage.restore.begin({ sourceRevision: 5, recordCount: 7 });
      await storage.restore.append([
        { type: "meta", formatVersion: 1, revision: 5 },
        { type: "setting", key: "language", value: "ko" },
        {
          type: "preset",
          id: "preset",
          position: 4,
          data: { name: "Preset", temperature: 50 },
        },
        {
          type: "module",
          id: "module",
          position: 2,
          data: { name: "Module", description: "Restored" },
        },
        {
          type: "author-note",
          data: {
            id: "note",
            name: "Note",
            content: "Text",
            contentHash: "",
            updatedAt: 100,
          },
        },
        {
          type: "plugin",
          id: "example",
          position: 7,
          script: "const enabled = true;",
          data: {
            name: "Example",
            version: "3.0",
            enabled: true,
            arguments: {},
            realArg: {},
            customLink: [],
            argMeta: {},
          },
        },
        { type: "cold-storage", key, value: "archive" },
      ]);
      const result = await storage.restore.apply();
      expect(result.applied).toBe(7);
      expect(await storage.setting.get("language")).toBe("ko");
      expect(
        await storage.preset.read("preset", "temperature", "position"),
      ).toEqual({ temperature: 50, position: 4 });
      expect(await storage.module.read("module")).toMatchObject({
        position: 2,
        description: "Restored",
      });
      expect(await storage.authorNote.read("note")).toMatchObject({
        updatedAt: 100,
        content: "Text",
      });
      expect(await storage.plugin.load("example")).toMatchObject({
        name: "Example",
        position: 7,
      });
      expect(await storage.plugin.script.load("example")).toMatchObject({
        script: "const enabled = true;",
      });
      expect(await storage.coldStorage.get(key)).toBe("archive");
    }));

  test("restores across batch boundaries and preserves graph ancestry", () =>
    withSqlStorage(driver, async (storage) => {
      await storage.character.create("Old");
      await storage.restore.begin({ sourceRevision: 3, recordCount: 0 });
      await storage.restore.append([
        { type: "meta", formatVersion: 1, revision: 3 },
        { type: "character", id: "c", position: 0, data: { name: "New" } },
        {
          type: "chat",
          characterId: "c",
          id: "chat",
          position: 0,
          data: { name: "Chat" },
        },
        {
          type: "branch",
          chatId: "chat",
          data: { id: "root", reason: "root", headMessageId: "m" },
        },
        { type: "author-note-settings", allowScriptWrite: true },
        {
          type: "message",
          chatId: "chat",
          id: "m",
          position: 0,
          originBranchId: "root",
          data: { role: "user", data: "hello" },
        },
      ]);
      await storage.restore.append(
        Array.from({ length: 500 }, (_, i) => ({
          type: "plugin-storage" as const,
          key: String(i),
          value: String(i),
        })),
      );
      await storage.restore.append([
        { type: "active-branch", chatId: "chat", branchId: "alt" },
        {
          type: "branch",
          chatId: "chat",
          data: {
            id: "alt",
            reason: "manual",
            parentBranchId: "root",
            forkMessageId: "m",
            headMessageId: "reply",
          },
        },
        {
          type: "message",
          chatId: "chat",
          id: "reply",
          position: 1,
          parentMessageId: "m",
          originBranchId: "alt",
          data: { role: "char", data: "world" },
        },
      ]);
      const result = await storage.restore.apply();
      expect(result.applied).toBe(509);
      expect(result.revision).toBe((await storage.getState()).revision);
      expect(await storage.character.count()).toBe(1);
      expect(await storage.authorNote.scriptWrite.get()).toBe(true);
      expect(await storage.pluginCustomStorage.count()).toBe(500);
      expect(await storage.message.list("chat")).toEqual(["m", "reply"]);
      expect((await storage.branch.graph("chat")).activeBranchId).toBe("alt");
    }));
});
