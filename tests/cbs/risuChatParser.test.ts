import { describe, expect, it } from "vitest";
import { parseArray, parseDict } from "src/ts/parser/cbsMatcher";
import { risuChatParser } from "src/ts/parser/risuChatParser";
import { findKeyValue } from "src/ts/util/util";
import {
  currentCbsSettings,
  currentParserPersonaPrompt,
  currentParserUserName,
  syncActiveParserRoom,
  withParserContext,
} from "src/ts/parser/parserState.svelte";
import { substituteCalcVars } from "src/ts/cbs/calcVars";

describe("risuChatParser chunk-scanned stack parser", () => {
  it("preserves plain text and expands legacy angle tags and basic CBS", () => {
    expect(risuChatParser("plain text without markup")).toBe(
      "plain text without markup",
    );
    expect(
      risuChatParser("Hello <user>, I am <char>!", {
        userName: "Alice",
        chara: "Bob",
      }),
    ).toBe("Hello Alice, I am Bob!");
  });

  it("handles nested blocks, each expansion, and function calls", () => {
    expect(
      risuChatParser("{{#each a§b§c as item}}[{{slot::item}}]{{/each}}"),
    ).toBe("[a][b][c]");

    const funcInput = [
      "{{#func greet arg0}}Hello {{arg::1}}!{{/func}}",
      "{{call::greet::world}}",
    ].join("");
    expect(risuChatParser(funcInput)).toBe("Hello world!");
  });

  it("handles pure blocks, literal single braces, and unclosed braces", () => {
    expect(
      risuChatParser("before {single} {{#pure}}{{user}}{{/pure}} after", {
        userName: "Alice",
      }),
    ).toBe("before {single} {{user}} after");

    expect(risuChatParser("prefix {{unclosed value")).toBe(
      "prefix {{unclosed value",
    );
  });

  it("handles legacy {#if ...#} blocks and bkspc/erase stack mutations", () => {
    expect(risuChatParser("{#if 1\nkept text#}")).toBe("kept text");
    expect(risuChatParser("{#if 0\ndropped text#}")).toBe("");
    expect(risuChatParser("one two three{{bkspc}}")).toBe("one two");
  });

  it("grows stackType dynamically when nesting exceeds initial capacity", () => {
    const depth = 40;
    const nested = "{{".repeat(depth) + "inner" + "}}".repeat(depth);
    expect(risuChatParser(nested)).toBe(nested);
  });
});

describe("CBS hot-path helpers", () => {
  it("handles falsy #when blocks with and without {{:else}} and normalized macro names", () => {
    expect(risuChatParser("{{#when::0}}dropped\nmultiline{{/when}}")).toBe("");
    expect(
      risuChatParser("{{#when::0}}dropped{{:else}}fallback{{/when}}"),
    ).toBe("fallback");
    expect(
      risuChatParser("{{ USER }} / {{c_h-a r}}", {
        userName: "Alice",
        chara: "Bob",
      }),
    ).toBe("Alice / Bob");
  });

  it("scans key=value templates without allocating and preserves first-match semantics", () => {
    const template = "=ignored\nfoo=first=val\nfoo=second\nbar=baz";
    expect(findKeyValue(template, "foo")).toBe("first=val");
    expect(findKeyValue(template, "bar")).toBe("baz");
    expect(findKeyValue(template, "missing")).toBeUndefined();
    expect(findKeyValue("", "foo")).toBeUndefined();
  });

  it("memoizes currentCbsSettings and fast-paths substituteCalcVars without sigils", () => {
    expect(currentCbsSettings()).toBe(currentCbsSettings());
    expect(substituteCalcVars("1 + 2 * 3")).toBe("1 + 2 * 3");
    expect(
      substituteCalcVars("$hp + 5", undefined, (name) =>
        name === "hp" ? "10" : "0",
      ),
    ).toBe("10 + 5");
  });

  it("parses JSON arrays and objects in CBS helpers and templates", () => {
    expect(parseArray("[1,2,3]")).toEqual([1, 2, 3]);
    expect(parseArray(' ["a", null, true] ')).toEqual(["a", null, true]);
    expect(parseArray("[]")).toEqual([]);
    expect(parseArray("a§b§c")).toEqual(["a", "b", "c"]);
    expect(parseArray("[invalid")).toEqual(["[invalid"]);
    expect(parseArray('{"a":1}')).toEqual(['{"a":1}']);

    expect(parseDict('{"a":1,"b":"two"}')).toEqual({ a: 1, b: "two" });
    expect(parseDict(' {"ok":true} ')).toEqual({ ok: true });
    expect(parseDict("{invalid")).toEqual({});
    expect(parseDict("[1,2]")).toEqual({});
    expect(parseDict("plain")).toEqual({});

    expect(risuChatParser("{{arrayelement::[1,2,3]::0}}")).toBe("1");
    expect(risuChatParser('{{join::["a","b"]::;}}')).toBe("a;b");
    expect(
      risuChatParser('{{#each ["x","y","z"] as item}}[{{slot::item}}]{{/each}}'),
    ).toBe("[x][y][z]");
    expect(risuChatParser('{{dictelement::{"name":"John"}::name}}')).toBe(
      "John",
    );
  });
});

describe("CBS active persona and async parser context", () => {
  it("resolves {{user}} and {{persona}} from synced room state and updates on persona switch", () => {
    try {
      syncActiveParserRoom({
        userName: "John",
        personaPrompt: "Brave traveler",
      });
      expect(risuChatParser("{{user}} - {{persona}}")).toBe(
        "John - Brave traveler",
      );

      // Explicit per-call override takes precedence without leaking.
      expect(risuChatParser("{{user}}", { userName: "Override" })).toBe(
        "Override",
      );
      expect(risuChatParser("{{user}}")).toBe("John");

      // Switching persona immediately reflects in subsequent parses.
      syncActiveParserRoom({
        userName: "Jane",
        personaPrompt: "Quiet scholar",
      });
      expect(risuChatParser("{{user}} - {{persona}}")).toBe(
        "Jane - Quiet scholar",
      );
    } finally {
      syncActiveParserRoom(null);
    }

    expect(currentParserUserName()).toBe("User");
    expect(currentParserPersonaPrompt()).toBe("");
  });

  it("does not leak active userName when overlapping withParserContext calls finish out of order", async () => {
    let finishA: (() => void) | undefined;
    let finishB: (() => void) | undefined;

    const jobA = withParserContext(
      { userName: "Luna", personaPrompt: "Prompt A" },
      () =>
        new Promise<void>((resolve) => {
          finishA = resolve;
        }),
    );
    const jobB = withParserContext(
      { userName: "Stella", personaPrompt: "Prompt B" },
      () =>
        new Promise<void>((resolve) => {
          finishB = resolve;
        }),
    );

    expect(currentParserUserName()).toBe("Stella");
    expect(currentParserPersonaPrompt()).toBe("Prompt B");

    // Finish A before B (A+, B+, A-, B-): B remains active while running.
    finishA?.();
    await jobA;
    expect(currentParserUserName()).toBe("Stella");
    expect(currentParserPersonaPrompt()).toBe("Prompt B");

    // Finish B: no stale context leaks into module state.
    finishB?.();
    await jobB;
    expect(currentParserUserName()).toBe("User");
    expect(currentParserPersonaPrompt()).toBe("");
    expect(risuChatParser("{{user}}")).toBe("User");
  });
});
