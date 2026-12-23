import { describe, expect, it } from "vitest";
import { risuChatParser } from "src/ts/parser/risuChatParser";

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
