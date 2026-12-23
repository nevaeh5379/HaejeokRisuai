import { flushSync } from "svelte";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import {
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import {
  getChatVar,
  getGlobalChatVar,
  loadChatVarTarget,
  setChatVar,
  setGlobalChatVar,
  syncActiveChatVarSnapshot,
} from "src/ts/parser/chatVar.svelte";
import { calcString, substituteCalcVars } from "src/ts/cbs";

describe("chatVar defaultVariables & snapshot resolution (real SQLite)", () => {
  const tempDirs: string[] = [];
  let activeStorage: SqliteStorage | null = null;

  afterEach(async () => {
    clearActiveSelection();
    setSqlStorageForTesting(null);
    if (activeStorage) {
      await activeStorage.close();
      activeStorage = null;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function openTestStorage(): Promise<SqliteStorage> {
    const dir = mkdtempSync(join(tmpdir(), "risuai-chatvar-test-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const storage = new SqliteStorage(executor);
    await storage.init();
    activeStorage = storage;
    setSqlStorageForTesting(storage);
    return storage;
  }

  test("resolves character defaultVariables, preset templateDefaultVariables, and scriptstate precedence", async () => {
    await openTestStorage();
    const sql = await getSqlStorage();

    const charHandle = await sql.character.create("Hero");
    await charHandle.update({
      defaultVariables: "hp=100\nshared=from_char\nmp=50",
    });
    const chatHandle = await sql.chat.create(charHandle.id, "Main Chat");

    const presetHandle = await sql.preset.create("Default Preset");
    await presetHandle.update({
      templateDefaultVariables: "shared=from_preset\nbonus=25",
    });
    await sql.preset.active.set(presetHandle.id);

    selectCharacter(charHandle.id, chatHandle.id);
    await syncActiveChatVarSnapshot();

    const bareTarget = { characterId: charHandle.id, chatId: chatHandle.id };

    // Character default variable works with bare target and without target
    expect(getChatVar("hp", bareTarget)).toBe("100");
    expect(getChatVar("hp")).toBe("100");
    expect(getChatVar("mp", bareTarget)).toBe("50");

    // Preset templateDefaultVariables works and character defaultVariables takes precedence over preset
    expect(getChatVar("bonus", bareTarget)).toBe("25");
    expect(getChatVar("shared", bareTarget)).toBe("from_char");

    // Unknown variable falls back to "null"
    expect(getChatVar("missing", bareTarget)).toBe("null");

    // substituteCalcVars + calcString resolves default variables with and without target
    expect(calcString(substituteCalcVars("$hp + $bonus", bareTarget))).toBe(125);
    expect(calcString(substituteCalcVars("$hp + $bonus"))).toBe(125);

    // setChatVar overrides default variable immediately and persists to SQLite
    expect(setChatVar("hp", "80", bareTarget)).toBe(true);
    expect(getChatVar("hp", bareTarget)).toBe("80");
    expect(getChatVar("hp")).toBe("80");

    // Wait briefly for fire-and-forget SQLite persistence
    await new Promise((resolve) => setTimeout(resolve, 30));
    const persisted = await sql.chat.read(chatHandle.id, "scriptstate");
    expect(persisted.scriptstate?.["$hp"]).toBe("80");
  });

  test("resolves group chat defaultVariables via ISqlStorage.group", async () => {
    await openTestStorage();
    const sql = await getSqlStorage();

    const groupHandle = await sql.group.create("Party");
    await groupHandle.update({ defaultVariables: "gold=500" });
    const chatHandle = await sql.chat.create(groupHandle.id, "Group Chat");

    selectCharacter(groupHandle.id, chatHandle.id);
    await syncActiveChatVarSnapshot();

    expect(
      getChatVar("gold", {
        characterId: groupHandle.id,
        chatId: chatHandle.id,
      }),
    ).toBe("500");
  });

  test("loadChatVarTarget works for non-active chats while bare non-active targets stay isolated", async () => {
    await openTestStorage();
    const sql = await getSqlStorage();

    const charA = await sql.character.create("CharA");
    await charA.update({ defaultVariables: "role=alpha" });
    const chatA = await sql.chat.create(charA.id, "ChatA");

    const charB = await sql.character.create("CharB");
    await charB.update({ defaultVariables: "role=beta" });
    const chatB = await sql.chat.create(charB.id, "ChatB");

    selectCharacter(charA.id, chatA.id);
    await syncActiveChatVarSnapshot();

    // Bare non-active target must not leak active chat variables
    expect(
      getChatVar("role", { characterId: charB.id, chatId: chatB.id }),
    ).toBe("null");

    // Enriched snapshot target works even when not the active selection
    const enrichedB = await loadChatVarTarget({
      characterId: charB.id,
      chatId: chatB.id,
    });
    expect(getChatVar("role", enrichedB)).toBe("beta");
  });

  test("resolves globalChatVariables from SQLite settings", async () => {
    await openTestStorage();
    const sql = await getSqlStorage();

    const charHandle = await sql.character.create("GlobalTester");
    const chatHandle = await sql.chat.create(charHandle.id, "Chat");
    await sql.setting.set("globalChatVariables", { world: "eldoria" });

    selectCharacter(charHandle.id, chatHandle.id);
    await syncActiveChatVarSnapshot();

    expect(getGlobalChatVar("world")).toBe("eldoria");
    expect(setGlobalChatVar("world", "avalon")).toBe(true);
    expect(getGlobalChatVar("world")).toBe("avalon");
  });

  test("loadChatVarTarget and unchanged re-syncs do not trigger reactive loops", async () => {
    await openTestStorage();
    const sql = await getSqlStorage();

    const charHandle = await sql.character.create("LoopGuard");
    await charHandle.update({ defaultVariables: "hp=42" });
    const chatHandle = await sql.chat.create(charHandle.id, "Chat");
    await chatHandle.update({ scriptstate: { $hp: "99" } });

    selectCharacter(charHandle.id, chatHandle.id);
    await syncActiveChatVarSnapshot();

    let runs = 0;
    let observed = "";
    const cleanup = $effect.root(() => {
      $effect(() => {
        runs += 1;
        observed = getChatVar("hp", {
          characterId: charHandle.id,
          chatId: chatHandle.id,
        });
      });
    });

    try {
      flushSync();
      expect(runs).toBe(1);
      expect(observed).toBe("99");

      // Repeated loadChatVarTarget and unchanged syncs must NOT re-trigger subscribers
      await loadChatVarTarget({
        characterId: charHandle.id,
        chatId: chatHandle.id,
      });
      await syncActiveChatVarSnapshot();
      flushSync();
      expect(runs).toBe(1);
    } finally {
      cleanup();
    }
  });
});
