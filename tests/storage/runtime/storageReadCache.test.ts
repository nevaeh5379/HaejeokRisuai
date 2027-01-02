// @vitest-environment node

import { describe, expect, test } from "vitest";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { notifyDomainKeysChanged } from "src/ts/storage/sql/storageEvents.svelte";
import {
  countQueries,
  resetTrace,
  withCachedStorage,
  type QueryTrace,
} from "../helpers/tracedCachedStorage.ts";

async function settingCacheScenario(
  _storage: ISqlStorage,
  trace: QueryTrace,
  sql: ISqlStorage,
): Promise<void> {
  resetTrace(trace);
  const [initialSettings] = await Promise.all([
    sql.setting.getMany(["zoomsize", "lineHeight"]),
    sql.setting.get("enabledModules"),
  ]);
  expect(await sql.setting.get("zoomsize")).toBe(initialSettings.zoomsize);
  expect(countQueries(trace, "system__settings")).toBe(1);
  await sql.setting.set("zoomsize", 125);
  resetTrace(trace);
  expect(await sql.setting.get("zoomsize")).toBe(125);
  expect(countQueries(trace, "system__settings")).toBe(1);
}

async function presetCacheScenario(
  storage: ISqlStorage,
  trace: QueryTrace,
  sql: ISqlStorage,
): Promise<void> {
  const preset = await storage.preset.create("Cache Preset");
  await storage.preset.active.set(preset.id);
  resetTrace(trace);
  const activePreset = await sql.preset.active.get();
  const activePresetAgain = await sql.preset.active.get();
  expect(activePreset?.id).toBe(preset.id);
  expect(activePresetAgain?.id).toBe(preset.id);
  expect(countQueries(trace, "system__bot_presets")).toBe(1);
  expect((await activePreset?.get("name", "aiModel"))?.name).toBe("Cache Preset");
  expect((await sql.preset.read(preset.id, "name", "aiModel")).name).toBe(
    "Cache Preset",
  );
  expect(countQueries(trace, "system__bot_presets")).toBe(2);
}

async function moduleCacheScenario(
  storage: ISqlStorage,
  trace: QueryTrace,
  sql: ISqlStorage,
): Promise<void> {
  const mod = await storage.module.create("Cache Module");
  resetTrace(trace);
  expect(await sql.module.count()).toBe(1);
  expect(await sql.module.count()).toBe(1);
  expect((await sql.module.read(mod.id)).name).toBe("Cache Module");
  expect((await sql.module.read(mod.id)).name).toBe("Cache Module");
  expect(countQueries(trace, "system__module_records")).toBe(2);
  await sql.module.update(mod.id, { name: "Updated Module" });
  resetTrace(trace);
  expect((await sql.module.read(mod.id)).name).toBe("Updated Module");
  expect(countQueries(trace, "system__module_records")).toBe(1);
}

async function conversationCacheScenario(
  storage: ISqlStorage,
  trace: QueryTrace,
  sql: ISqlStorage,
): Promise<void> {
  const char = await storage.character.create("Cache Hero");
  const chat = await storage.chat.create(char.id, "Cache Chat");
  resetTrace(trace);
  expect((await sql.character.read(char.id, "name", "image")).name).toBe("Cache Hero");
  expect((await sql.character.read(char.id, "name", "image")).name).toBe("Cache Hero");
  expect(countQueries(trace, "character__characters")).toBe(1);
  await sql.character.update(char.id, { name: "Updated Hero" });
  resetTrace(trace);
  expect((await sql.character.read(char.id, "name", "image")).name).toBe("Updated Hero");
  expect(countQueries(trace, "character__characters")).toBe(0);
  resetTrace(trace);
  expect((await sql.chat.read(chat.id, "name", "modules")).name).toBe("Cache Chat");
  expect((await sql.chat.read(chat.id, "name", "modules")).name).toBe("Cache Chat");
  expect(countQueries(trace, "chat__chats")).toBe(1);
  await sql.chat.update(chat.id, { name: "Updated Chat" });
  resetTrace(trace);
  expect((await sql.chat.read(chat.id, "name", "modules")).name).toBe("Updated Chat");
  expect(countQueries(trace, "chat__chats")).toBe(0);
}

async function presetSubsetCacheScenario(
  storage: ISqlStorage,
  trace: QueryTrace,
  sql: ISqlStorage,
): Promise<void> {
  const preset = await storage.preset.create("Subset Preset");
  await storage.preset.update(preset.id, {
    aiModel: "pluginmodel:::demo",
    subModel: "sub-demo",
    temperature: 75,
    maxContext: 8192,
    maxResponse: 1024,
    frequencyPenalty: 10,
    PresensePenalty: 20,
    currentPluginProvider: "demo",
    moduleIntergration: "mod-a",
  });
  resetTrace(trace);
  await sql.preset.read(
    preset.id,
    "name",
    "aiModel",
    "subModel",
    "temperature",
    "maxContext",
    "maxResponse",
    "frequencyPenalty",
    "PresensePenalty",
    "currentPluginProvider",
    "moduleIntergration",
  );
  expect(countQueries(trace, "system__bot_presets")).toBe(1);

  const subsets = await Promise.all([
    sql.preset.read(preset.id, "aiModel"),
    sql.preset.read(preset.id, "subModel"),
    sql.preset.read(preset.id, "temperature"),
    sql.preset.read(preset.id, "maxContext"),
    sql.preset.read(preset.id, "maxResponse"),
    sql.preset.read(preset.id, "frequencyPenalty"),
    sql.preset.read(preset.id, "PresensePenalty"),
    sql.preset.read(preset.id, "currentPluginProvider"),
    sql.preset.read(preset.id, "moduleIntergration"),
    sql.preset.read(preset.id, "aiModel", "currentPluginProvider", "temperature"),
  ]);
  expect(subsets[0].aiModel).toBe("pluginmodel:::demo");
  expect(subsets[9].temperature).toBe(75);
  expect(countQueries(trace, "system__bot_presets")).toBe(1);

  await sql.preset.update(preset.id, { temperature: 90 });
  resetTrace(trace);
  expect((await sql.preset.read(preset.id, "temperature")).temperature).toBe(90);
  expect(countQueries(trace, "system__bot_presets")).toBe(0);
}

async function interactionTouchPreservesCharacterCacheScenario(
  storage: ISqlStorage,
  trace: QueryTrace,
  sql: ISqlStorage,
): Promise<void> {
  const char = await storage.character.create("Touch Hero");
  await storage.character.update(char.id, {
    desc: "Cached description",
    modules: ["mod-1"],
    lastInteraction: 1000,
  });
  resetTrace(trace);

  expect(await sql.character.count()).toBe(1);
  expect(
    (await sql.character.read(char.id, "name", "desc", "modules", "lastInteraction"))
      .desc,
  ).toBe("Cached description");
  expect(countQueries(trace, "character__characters")).toBe(2);

  await sql.character.update(char.id, { lastInteraction: 2000 });
  resetTrace(trace);

  // Local write-through updates lastInteraction while preserving unrelated fields and count.
  expect(await sql.character.count()).toBe(1);
  expect(
    (await sql.character.read(char.id, "name", "desc", "modules", "lastInteraction"))
      .lastInteraction,
  ).toBe(2000);
  expect(countQueries(trace, "character__characters")).toBe(0);

  // External single-field invalidation refreshes only the changed field.
  await storage.character.update(char.id, { lastInteraction: 3000 });
  notifyDomainKeysChanged("character", "lastInteraction");
  resetTrace(trace);

  expect((await sql.character.read(char.id, "name", "desc", "modules")).desc).toBe(
    "Cached description",
  );
  expect(countQueries(trace, "character__characters")).toBe(0);
  expect(
    (await sql.character.read(char.id, "lastInteraction")).lastInteraction,
  ).toBe(3000);
  expect(countQueries(trace, "character__characters")).toBe(1);
}

describe("shared SQL storage read cache (real SQLite)", () => {
  test("coalesces settings reads and invalidates on writes", async () => {
    await withCachedStorage(settingCacheScenario);
  });
  test("coalesces preset active/read and invalidates on mutations", async () => {
    await withCachedStorage(presetCacheScenario);
  });
  test("serves overlapping preset subset reads without LRU thrashing", async () => {
    await withCachedStorage(presetSubsetCacheScenario);
  });
  test("coalesces module reads and invalidates on updates", async () => {
    await withCachedStorage(moduleCacheScenario);
  });
  test("coalesces character/chat reads and invalidates on updates", async () => {
    await withCachedStorage(conversationCacheScenario);
  });
  test("preserves unrelated character fields and count across lastInteraction-only touches", async () => {
    await withCachedStorage(interactionTouchPreservesCharacterCacheScenario);
  });
});
