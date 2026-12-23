import { describe, expect, it } from "vitest";
import { parseScripts } from "src/ts/process/scripts/scriptExecution";
import { illustrationDisplayLayout } from "src/ts/process/illustration/illustrationDisplay";
import {
  acquireScriptingEngineState,
  ScriptingEngines,
} from "src/ts/process/lua/engine";
import type { customscript } from "@risuai/protocol/domain/database.ts";

describe("scriptExecution parseScripts memoization and illustration fast-path", () => {
  it("memoizes parsed script metadata without mutating input scripts and invalidates on flag edits", () => {
    const scriptA: customscript = {
      comment: "high priority",
      in: "foo",
      out: "bar",
      type: "editdisplay",
      ableFlag: true,
      flag: "g<order 10, cbs>",
    };
    const scriptB: customscript = {
      comment: "normal",
      in: "baz",
      out: "qux",
      type: "editdisplay",
      ableFlag: false,
      flag: "g",
    };

    const first = parseScripts([scriptB, scriptA]);
    const second = parseScripts([scriptB, scriptA]);

    expect(first[0].order).toBe(10);
    expect(first[0].actions).toEqual(["cbs"]);
    expect(first[0].script.flag).toBe("g");
    expect(scriptA.flag).toBe("g<order 10, cbs>");
    expect(second[0]).toBe(first[0]);

    scriptA.flag = "i<order 2, move_top>";
    const third = parseScripts([scriptB, scriptA]);
    expect(third[0].order).toBe(2);
    expect(third[0].actions).toEqual(["move_top"]);
    expect(third[0].script.flag).toBe("i");
  });

  it("returns plain text immediately from illustrationDisplayLayout when no markers or illustrations exist", () => {
    const result = illustrationDisplayLayout("Hello world");
    expect(result).toEqual({ display: "Hello world", bindings: "[]" });
  });

  it("shares a single pooled Lua engine state across edit modes for the same script", () => {
    ScriptingEngines.clear();
    const code = "function onOutput() end";
    const displayState = acquireScriptingEngineState("editDisplay", code);
    const outputState = acquireScriptingEngineState("editOutput", code);
    expect(outputState).toBe(displayState);
    expect(ScriptingEngines.size).toBe(1);
    ScriptingEngines.clear();
  });
});
