// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { loreBook } from "../../shared/protocol/domain/database.ts";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import {
  createDebouncedLoreSaver,
  shouldSkipLoreHydration,
} from "../../frontend/lib/SideBars/LoreBook/loreBookPersistence.ts";

const tempDirs: string[] = [];

/**
 * Creates a temporary real SQLite storage instance for integration testing.
 * 통합 테스트용 임시 실제 SQLite 저장소 인스턴스를 생성함.
 */
async function openStorage(): Promise<SqliteStorage> {
  const dir = mkdtempSync(join(tmpdir(), "risuai-lore-persist-test-"));
  tempDirs.push(dir);
  const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  return storage;
}

/**
 * Builds a sample lorebook entry with optional overrides.
 * 선택적 덮어쓰기가 적용된 샘플 로어북 항목을 생성함.
 */
function makeLoreEntry(overrides: Partial<loreBook> = {}): loreBook {
  return {
    key: "kingdom",
    secondkey: "",
    insertorder: 100,
    comment: "Kingdom Lore",
    content: "Original kingdom description",
    mode: "normal",
    alwaysActive: false,
    selective: false,
    ...overrides,
  };
}

describe("createDebouncedLoreSaver", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("coalesces rapid edits and persists once after debounce delay", () => {
    vi.useFakeTimers();
    const saver = createDebouncedLoreSaver<string, loreBook[]>(400);
    const saved: Array<{ id: string; entries: loreBook[] }> = [];
    const saveFn = async (id: string, entries: loreBook[]): Promise<void> => {
      saved.push({ id, entries });
    };

    const first = [makeLoreEntry({ content: "Draft 1" })];
    const second = [makeLoreEntry({ content: "Draft 2" })];
    saver.schedule("char-1", first, JSON.stringify(first), saveFn);
    vi.advanceTimersByTime(200);
    saver.schedule("char-1", second, JSON.stringify(second), saveFn);
    expect(saver.hasPending()).toBe(true);
    expect(saved).toHaveLength(0);

    vi.advanceTimersByTime(400);
    expect(saver.hasPending()).toBe(false);
    expect(saved).toEqual([{ id: "char-1", entries: second }]);
    expect(saver.isEcho(JSON.stringify(second))).toBe(true);
  });

  test("flushes pending edits immediately to the original target ID", () => {
    vi.useFakeTimers();
    const saver = createDebouncedLoreSaver<string, loreBook[]>(400);
    const saved: Array<{ id: string; entries: loreBook[] }> = [];
    const saveFn = async (id: string, entries: loreBook[]): Promise<void> => {
      saved.push({ id, entries });
    };

    const edited = [makeLoreEntry({ content: "Flushed before switch" })];
    saver.schedule("char-a", edited, JSON.stringify(edited), saveFn);
    saver.flush();

    expect(saver.hasPending()).toBe(false);
    expect(saved).toEqual([{ id: "char-a", entries: edited }]);
  });
});

describe("shouldSkipLoreHydration", () => {
  test("skips own save echoes and pending edits, but hydrates external updates", () => {
    expect(
      shouldSkipLoreHydration({
        incomingJson: '[{"comment":"A"}]',
        currentJson: '[{"comment":"A"}]',
        hasPendingSave: false,
        isSaveEcho: true,
      }),
    ).toBe(true);

    expect(
      shouldSkipLoreHydration({
        incomingJson: '[{"comment":"Old"}]',
        currentJson: '[{"comment":"Typing"}]',
        hasPendingSave: true,
        isSaveEcho: false,
      }),
    ).toBe(true);

    expect(
      shouldSkipLoreHydration({
        incomingJson: '[{"comment":"A"},{"comment":"New"}]',
        currentJson: '[{"comment":"A"}]',
        hasPendingSave: false,
        isSaveEcho: false,
      }),
    ).toBe(false);
  });
});

describe("SQLite lorebook edit persistence (real SQLite)", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists globalLore edits via debounced flush", async () => {
    const storage = await openStorage();
    try {
      const char = await storage.character.create("Lore Tester");
      await storage.character.update(char.id, {
        globalLore: [makeLoreEntry({ comment: "Initial", content: "v1" })],
      });

      const saver = createDebouncedLoreSaver<string, loreBook[]>(400);
      const edited = [
        makeLoreEntry({
          comment: "Updated Title",
          key: "castle, keep",
          content: "Updated content v2",
          alwaysActive: true,
          insertorder: 250,
        }),
      ];
      saver.schedule(char.id, edited, JSON.stringify(edited), async (id, entries) => {
        await storage.character.update(id, { globalLore: entries });
      });
      saver.flush();
      await new Promise((resolve) => setTimeout(resolve, 20));

      const readChar = await storage.character.read(char.id, "globalLore");
      expect(readChar.globalLore).toHaveLength(1);
      expect(readChar.globalLore[0]?.comment).toBe("Updated Title");
      expect(readChar.globalLore[0]?.key).toBe("castle, keep");
      expect(readChar.globalLore[0]?.content).toBe("Updated content v2");
      expect(readChar.globalLore[0]?.alwaysActive).toBe(true);
      expect(readChar.globalLore[0]?.insertorder).toBe(250);
    } finally {
      await storage.close();
    }
  });
});

describe("SQLite localLore edit persistence (real SQLite)", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists localLore edits via debounced flush", async () => {
    const storage = await openStorage();
    try {
      const char = await storage.character.create("Local Lore Tester");
      const chat = await storage.chat.create(char.id, "Session 1");
      const saver = createDebouncedLoreSaver<string, loreBook[]>(400);
      const edited = [
        makeLoreEntry({
          comment: "Chat Secret",
          key: "secret",
          content: "Local lore persisted",
          selective: true,
          secondkey: "whisper",
        }),
      ];
      saver.schedule(chat.id, edited, JSON.stringify(edited), async (id, entries) => {
        await storage.chat.update(id, { localLore: entries });
      });
      saver.flush();
      await new Promise((resolve) => setTimeout(resolve, 20));

      const readChat = await storage.chat.read(chat.id, "localLore");
      expect(readChat.localLore).toHaveLength(1);
      expect(readChat.localLore[0]?.comment).toBe("Chat Secret");
      expect(readChat.localLore[0]?.content).toBe("Local lore persisted");
      expect(readChat.localLore[0]?.selective).toBe(true);
      expect(readChat.localLore[0]?.secondkey).toBe("whisper");
    } finally {
      await storage.close();
    }
  });
});
