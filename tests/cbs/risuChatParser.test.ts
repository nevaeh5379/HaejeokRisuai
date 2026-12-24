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
import { calcString, substituteCalcVars } from "src/ts/cbs";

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

describe("calcString zero-allocation evaluator", () => {
  it("evaluates arithmetic, precedence, parentheses, unary minus, and scientific notation", () => {
    expect(calcString("1 + 2 * 3")).toBe(7);
    expect(calcString("(1 + 2) * 3")).toBe(9);
    expect(calcString("2 ^ 3 + 10 % 4")).toBe(10);
    expect(calcString("-5 + 3")).toBe(-2);
    expect(calcString("3 + -2")).toBe(1);
    expect(calcString("-(3 + 4)")).toBe(-7);
    expect(calcString("0.0 + 2")).toBe(2);
    expect(calcString("1.5 * 2")).toBe(3);
    expect(calcString("1e2 + 5")).toBe(105);
    expect(calcString("2.5e-1")).toBe(0.25);
  });

  it("evaluates comparisons, logical operators, null, and incomplete expressions", () => {
    expect(calcString("5 >= 5 && 3 < 4")).toBe(1);
    expect(calcString("5 == 4 || 2 != 3")).toBe(1);
    expect(calcString("3 ≤ 3")).toBe(1);
    expect(calcString("4 ≥ 5")).toBe(0);
    expect(calcString("2 ≠ 3")).toBe(1);
    expect(calcString("!0")).toBe(1);
    expect(calcString("!1")).toBe(0);
    expect(calcString("null + 5")).toBe(5);
    expect(calcString("NULL + 3")).toBe(3);
    expect(calcString("")).toBe(0);
    expect(calcString("()")).toBe(0);
    expect(calcString("(1 + 2 * 3")).toBe(7);
  });
});

describe("CBS fast paths, streaming #each, and multiline #when", () => {
  it("supports single-colon and double-colon syntax for hot CBS functions", () => {
    expect(
      risuChatParser(
        "{{settempvar:k:val}}{{tempvar:k}}|{{gettempvar:k}}|{{TEMPVAR::k}}",
      ),
    ).toBe("val|val|val");
    expect(
      risuChatParser(
        "{{calc:1+2*3}}|{{calc::(1+2)*3}}|{{? 10 % 3}}|{{floor:3.9}}|{{floor::-2.1}}",
      ),
    ).toBe("7|9|1|3|-3");
    expect(
      risuChatParser(
        "{{equal:a:a}}|{{equal:a:b}}|{{notequal:a:b}}|{{not_equal::a::a}}",
      ),
    ).toBe("1|0|1|0");
    expect(risuChatParser("{{a:x:y}}|{{a::p::q}}")).toBe('["x","y"]|["p","q"]');
    expect(risuChatParser("before{{return::early}}after")).toBe("early");
  });

  it("streams nested #each loops and handles range, slot-only, and keep modes", () => {
    expect(
      risuChatParser(
        "{{#each {{range::3}} as i}}({{#each {{range::2}} as j}}{{slot::i}}.{{slot::j}}{{/each}}){{/each}}",
      ),
    ).toBe("(0.00.1)(1.01.1)(2.02.1)");
    expect(
      risuChatParser('{{#each ["x","y","z"] x}}{{slot::x}}{{/each}}'),
    ).toBe("xyz");
    expect(
      risuChatParser("{{#each::keep a§b as item}} {{slot::item}} {{/each}}"),
    ).toBe(" a  b ");
    expect(risuChatParser("{{range::[2,8,2]}}")).toBe('["2","4","6"]');
  });
});

describe("CBS multiline #when block slicing", () => {
  it("handles multiline #when blocks with {{:else}}, blank-line trimming, and keep mode", () => {
    const truthyBlock = [
      "{{#when::a::is::a}}",
      "",
      "  kept line",
      "",
      "{{:else}}",
      "dropped line",
      "{{/when}}",
    ].join("\n");
    expect(risuChatParser(truthyBlock)).toBe("  kept line");

    const falsyBlock = [
      "{{#when::a::isnot::a}}",
      "dropped",
      "  {{:else}}  ",
      "",
      "fallback line",
      "",
      "{{/when}}",
    ].join("\n");
    expect(risuChatParser(falsyBlock)).toBe("fallback line");

    const keepBlock = [
      "{{#when::keep::1}}",
      "",
      "kept",
      "{{/when}}",
    ].join("\n");
    expect(risuChatParser(keepBlock)).toBe("\n\nkept\n");
  });
});

describe("Tiered IR compiler & VM correctness", () => {
  it("re-evaluates dynamic context and variables fresh after hot-template promotion", () => {
    const tpl =
      "{{user}} & {{char}} | {{fixnum::3.14159::2}} | {{and::1::1}} | {{or::0::1}} | {{join::[\"a\",\"b\"]::,}} | {{arrayelement::[\"x\",\"y\"]::1}}";
    // Run 3 times (cold -> promoted -> cached IR) with changing context each time.
    expect(risuChatParser(tpl, { userName: "Alice", chara: "Bob" })).toBe(
      "Alice & Bob | 3.14 | 1 | 1 | a,b | y",
    );
    expect(risuChatParser(tpl, { userName: "Carol", chara: "Dave" })).toBe(
      "Carol & Dave | 3.14 | 1 | 1 | a,b | y",
    );
    expect(risuChatParser(tpl, { userName: "Eve", chara: "Frank" })).toBe(
      "Eve & Frank | 3.14 | 1 | 1 | a,b | y",
    );
  });

  it("preserves non-taken #when branch side effects inside compiled #each loops", () => {
    const tpl =
      "{{settempvar::c::0}}" +
      "{{#each 1§2§3 as n}}" +
      "{{#when::{{? {{slot::n}} >= 3}}}}[H{{slot::n}}]{{settempvar::c::{{? {{tempvar::c}} + 1}}}}{{:else}}[L{{slot::n}}]{{/when}}" +
      "{{/each}}|c={{tempvar::c}}";
    expect(risuChatParser(tpl)).toBe("[L1][L2][H3]|c=3");
  });
});
