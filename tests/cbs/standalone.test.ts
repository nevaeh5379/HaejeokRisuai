import { describe, expect, it } from "vitest";
import {
  CbsFunction,
  CbsRegistry,
  createAllCbsEntries,
  createCbsEngine,
  type CbsExecuteParams,
  type RegisterCallbackResult,
} from "@risuai/cbs";

class ShoutCbsFunction extends CbsFunction {
  readonly name = "shout";
  readonly alias = [];
  readonly description = "Uppercases text with an exclamation mark.";

  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
    return `${(args[0] ?? "").toUpperCase()}!`;
  }
}

describe("@risuai/cbs standalone engine", () => {
  it("parses CBS markup with zero configuration and no frontend dependencies", () => {
    const engine = createCbsEngine({
      initialChatVars: { hp: "100" },
      initialGlobalVars: { toggle_hardmode: "1" },
    });

    expect(
      engine.parse(
        "Hello {{user}}! HP={{getvar::hp}}, Next={{? $hp + 25}}, Mode={{#when::toggle::hardmode}}HARD{{/when}}",
        { userName: "Alice" },
      ),
    ).toBe("Hello Alice! HP=100, Next=125, Mode=HARD");

    expect(
      engine.parse("{{setvar::gold::50}}Gold={{getvar::gold}}", {
        runVar: true,
      }),
    ).toBe("Gold=50");
    expect(engine.evaluateCalc("$hp + $gold")).toBe(150);
  });

  it("isolates state across engine instances and scoped overrides", () => {
    const engineA = createCbsEngine({ getUserName: () => "UserA", initialChatVars: { score: "10" } });
    const engineB = createCbsEngine({ getUserName: () => "UserB", initialChatVars: { score: "99" } });
    expect(engineA.parse("{{user}}:{{getvar::score}}")).toBe("UserA:10");
    expect(engineB.parse("{{user}}:{{getvar::score}}")).toBe("UserB:99");
    expect(engineA.parse("{{user}}/{{char}}", { userName: "TempUser", chara: "TempBot" })).toBe("TempUser/TempBot");
    expect(engineA.parse("{{user}}")).toBe("UserA");
  });

  it("handles headless defaults and pure-TS base64/xor/file/json helpers", () => {
    const engine = createCbsEngine({
      getTriggerId: () => "btn-42",
      getScreenWidth: () => 1280,
      getScreenHeight: () => 720,
      getBrowserLanguage: () => "ko-KR",
      initialChatVars: { obj: '{"name":"Risu"}' },
    });
    expect(engine.parse("{{trigger_id}}|{{screenwidth}}x{{screenheight}}|{{metadata::browserlanguage}}")).toBe("btn-42|1280x720|ko-KR");
    const encrypted = engine.parse("{{xor::hello-cbs}}");
    expect(engine.parse(`{{xordecrypt::${encrypted}}}`)).toBe("hello-cbs");
    expect(engine.parse("{{file::note.txt::aGVsbG8=}}")).toBe("hello");
    expect(engine.parse("{{element::{{getvar::obj}}::name}}")).toBe("Risu");
  });

  it("supports custom CBS functions via CbsRegistry", () => {
    const registry = new CbsRegistry(createAllCbsEntries()).add(new ShoutCbsFunction());
    expect(createCbsEngine({ registry }).parse("{{shout::hello}}")).toBe("HELLO!");
  });
});
