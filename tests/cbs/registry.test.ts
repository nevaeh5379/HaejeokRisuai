import { describe, expect, it } from "vitest";
import {
  calcString,
  CbsFunction,
  CbsRegistry,
  defaultCBSRegisterArg,
  registerCBS,
  type CbsContext,
  type CBSRegisterEntry,
  type matcherArg,
  type RegisterCallback,
} from "src/ts/cbs";

function createTestMatcherArg(overrides: Partial<matcherArg> = {}): matcherArg {
  return {
    chatID: 0,
    db: {} as matcherArg["db"],
    chara: null,
    rmVar: false,
    cbsConditions: {},
    ...overrides,
  };
}

describe("CBS OOP registry and extracted functions", () => {
  it("registers all built-in CBS entries without duplicate primary names", () => {
    const entries: CBSRegisterEntry[] = [];
    registerCBS({
      ...defaultCBSRegisterArg,
      registerFunction: (entry) => {
        entries.push(entry);
      },
    });

    const names = entries.map((entry) => entry.name);
    expect(entries.length).toBe(175);
    expect(new Set(names).size).toBe(entries.length);

    const docOnlyEntries = entries.filter((e) => e.callback === "doc_only");
    expect(docOnlyEntries.length).toBe(26);
    expect(docOnlyEntries.some((e) => e.name === "#if")).toBe(true);
    expect(docOnlyEntries.some((e) => e.name === "asset")).toBe(true);
  });

  it("executes representative extracted CBS functions through CbsContext", () => {
    const callbacks = new Map<string, RegisterCallback>();
    const vars = new Map<string, string>([["hp", "42"]]);

    registerCBS({
      ...defaultCBSRegisterArg,
      calcString,
      getChatVar: (key) => vars.get(key) ?? "null",
      setChatVar: (key, value) => {
        vars.set(key, value);
      },
      registerFunction: (entry) => {
        if (entry.callback === "doc_only") return;
        for (const key of [entry.name, ...entry.alias]) {
          callbacks.set(key, entry.callback);
        }
      },
    });

    const arg = createTestMatcherArg({ runVar: true });

    expect(callbacks.get("upper")?.("upper", arg, ["hello"], null)).toBe(
      "HELLO",
    );
    expect(callbacks.get("round")?.("round", arg, ["3.6"], null)).toBe("4");
    expect(callbacks.get("equal")?.("equal", arg, ["a", "a"], null)).toBe("1");
    expect(callbacks.get("equal")?.("equal", arg, ["a", "b"], null)).toBe("0");
    expect(callbacks.get("calc")?.("calc", arg, ["2+3*4"], null)).toBe("14");
    expect(callbacks.get("getvar")?.("getvar", arg, ["hp"], null)).toBe("42");

    callbacks.get("setvar")?.("setvar", arg, ["hp", "99"], null);
    expect(vars.get("hp")).toBe("99");

    const timeResult = callbacks.get("time")?.("time", arg, [], null);
    expect(typeof timeResult).toBe("string");
    expect(String(timeResult)).toMatch(/^\d+:\d+:\d+$/);
  });

  it("allows extending CbsRegistry with custom CbsFunction subclasses", () => {
    class DoubleCbsFunction extends CbsFunction {
      readonly name = "double_test";
      readonly description = "Doubles a numeric input.";

      execute(
        _ctx: CbsContext,
        _str: string,
        _matcherArg: matcherArg,
        args: string[],
      ): string {
        return String(Number(args[0] ?? 0) * 2);
      }
    }

    const registry = new CbsRegistry().add(new DoubleCbsFunction());
    const registered: CBSRegisterEntry[] = [];

    registry.registerAll({
      ...defaultCBSRegisterArg,
      registerFunction: (entry) => {
        registered.push(entry);
      },
    });

    expect(registered).toHaveLength(1);
    const fn = registered[0].callback;
    expect(typeof fn).toBe("function");
    if (typeof fn === "function") {
      expect(fn("double_test", createTestMatcherArg(), ["21"], null)).toBe(
        "42",
      );
    }
  });
});
