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
import {
  openInMemorySqlStorage,
  type StorageTestHandle,
} from "../storage/helpers/storageDrivers.ts";

describe("markdownRender decoded style LRU cache and hoisted selector parser", () => {
  let activeHandle: StorageTestHandle | null = null;

  afterEach(async () => {
    clearActiveSelection();
    setSqlStorageForTesting(null);
    if (activeHandle) {
      await activeHandle.close();
      activeHandle = null;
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
    activeHandle = await openInMemorySqlStorage();
    const { storage } = activeHandle;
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
