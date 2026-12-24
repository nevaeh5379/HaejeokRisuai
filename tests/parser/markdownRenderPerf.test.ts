// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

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

import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { clearActiveSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import {
  encodeStyle,
  renderHighlightableMarkdown,
  trimMarkdown,
} from "src/ts/parser/markdownRender";
import { ParseMarkdown } from "src/ts/parser/parseMarkdownFlow";
import {
  openInMemorySqlStorage,
  type StorageTestHandle,
} from "../storage/helpers/storageDrivers.ts";

let activeHandle: StorageTestHandle | null = null;

async function initTestStorage(): Promise<ISqlStorage> {
  activeHandle = await openInMemorySqlStorage();
  setSqlStorageForTesting(activeHandle.storage);
  return activeHandle.storage;
}

async function cleanupTestStorage(): Promise<void> {
  clearActiveSelection();
  setSqlStorageForTesting(null);
  if (activeHandle) {
    await activeHandle.close();
    activeHandle = null;
  }
}

describe("markdownRender and parseMarkdownFlow optimizations (ISqlStorage)", () => {
  afterEach(cleanupTestStorage);

  it("renders nested and unterminated <Thoughts> blocks and tool calls", async () => {
    await initTestStorage();

    const nested = await ParseMarkdown(
      "before <Thoughts>outer <Thoughts>inner</Thoughts> tail</Thoughts> after",
    );
    expect(nested).toContain("<details><summary>");
    expect(nested).toContain("outer");
    expect(nested).toContain("tail");
    expect(nested).toContain("before");
    expect(nested).toContain("after");

    const unterminated = await ParseMarkdown("start <Thoughts>no close");
    expect(unterminated).toContain("start");

    const toolCall = await ParseMarkdown(
      "before <tool_call>id\uf100search_docs\uf100ok</tool_call> after",
    );
    expect(toolCall).toContain("x-risu-tool-call");
    expect(toolCall).toContain("search_docs");
  });

  it("highlights multiple code blocks in one pass and preserves plain blocks", async () => {
    const md = [
      "```json",
      '{"ok": true}',
      "```",
      "",
      "```ts",
      "const value: number = 42;",
      "```",
      "",
      "```unknownlang",
      "plain <tag>",
      "```",
    ].join("\n");

    const rendered = await renderHighlightableMarkdown(md);
    expect(rendered).toContain('x-hl-lang="json"');
    expect(rendered).toContain('x-hl-lang="ts"');
    expect(rendered).toContain("<pre><code>plain &lt;tag&gt;\n</code></pre>");
    expect(rendered).not.toContain("<pre-hljs-placeholder");
  });

  it("wraps smart and straight quotes in a single pass and scopes styles", async () => {
    const quoted = await renderHighlightableMarkdown(
      'She said "hello" and “world”.',
    );
    expect(quoted).toContain('<mark risu-mark="quote2">');
    expect(quoted).toContain("hello");
    expect(quoted).toContain("world");

    const styled = trimMarkdown(
      encodeStyle(
        '<style>.card { color: red; }</style><div class="card">hi</div>',
      ),
    );
    expect(styled).toContain(".chattext .x-risu-card");
    expect(styled).toContain('class="x-risu-card"');
  });
});
