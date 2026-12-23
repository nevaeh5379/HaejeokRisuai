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

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import { clearActiveSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import {
  encodeStyle,
  renderHighlightableMarkdown,
  trimMarkdown,
} from "src/ts/parser/markdownRender";
import { ParseMarkdown } from "src/ts/parser/parseMarkdownFlow";

const tempDirs: string[] = [];
let activeStorage: SqliteStorage | null = null;

async function initRealSqlite(): Promise<SqliteStorage> {
  const dir = mkdtempSync(join(tmpdir(), "risuai-md-perf-"));
  tempDirs.push(dir);
  const storage = new SqliteStorage(
    createNodeSqliteExecutor(join(dir, "test.sqlite")),
  );
  await storage.init();
  activeStorage = storage;
  setSqlStorageForTesting(storage);
  return storage;
}

async function cleanupRealSqlite(): Promise<void> {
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
}

describe("markdownRender and parseMarkdownFlow optimizations (real SQLite)", () => {
  afterEach(cleanupRealSqlite);

  it("renders nested and unterminated <Thoughts> blocks and tool calls", async () => {
    await initRealSqlite();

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
