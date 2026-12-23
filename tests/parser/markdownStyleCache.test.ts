// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";

vi.hoisted(() => {
  if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
    window.matchMedia = (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  }
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import {
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import {
  setChatVar,
  syncActiveChatVarSnapshot,
} from "src/ts/parser/chatVar.svelte";
import { encodeStyle, trimMarkdown } from "src/ts/parser/markdownRender";

describe("markdownRender decoded style LRU cache and hoisted selector parser", () => {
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

  test("memoizes static style blocks and scopes complex selectors consistently", () => {
    const html = encodeStyle(
      "<style>.card .title, .x-risu-keep { color: red; } @media (max-width: 600px) { .card { padding: 4px; } }</style><div class='card'><span class='title'>Hi</span></div>",
    );

    const first = trimMarkdown(html);
    const second = trimMarkdown(html);

    expect(first).toBe(second);
    expect(first).toContain(".chattext .x-risu-card .x-risu-title");
    expect(first).toContain(".chattext .x-risu-keep");
    expect(first).not.toContain(".x-risu-x-risu-keep");
    expect(first).toContain("@media (max-width: 600px){.chattext .x-risu-card");
  });

  test("bypasses cache for dynamic CBS style blocks when chat variables change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-style-cache-"));
    tempDirs.push(dir);
    const storage = new SqliteStorage(
      createNodeSqliteExecutor(join(dir, "test.sqlite")),
    );
    await storage.init();
    activeStorage = storage;
    setSqlStorageForTesting(storage);

    const charHandle = await storage.character.create("Style Hero");
    const chatHandle = await storage.chat.create(charHandle.id, "Style Chat");
    selectCharacter(charHandle.id, chatHandle.id);
    await syncActiveChatVarSnapshot();

    const html = encodeStyle(
      "<style>.accent { color: {{getvar::theme_color}}; }</style><p>Test</p>",
    );

    setChatVar("theme_color", "red");
    const first = trimMarkdown(html);
    setChatVar("theme_color", "blue");
    const second = trimMarkdown(html);

    expect(first).toContain("color:red");
    expect(second).toContain("color:blue");
  });
});
