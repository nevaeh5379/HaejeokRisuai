import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureRapidCbsReady,
  isRapidCbsReady,
  resetRapidCbs,
  tryParseWithRapidCbs,
} from "./rapidcbs";

const wasmBytes = readFileSync(
  resolve(process.cwd(), "node_modules/@panpka/rapidcbs/dist/rcbs.wasm"),
);

describe("@panpka/rapidcbs integration", () => {
  afterEach(() => {
    resetRapidCbs();
  });

  it("returns null before WASM is initialized so JS fallback handles parsing", () => {
    expect(isRapidCbsReady()).toBe(false);
    expect(tryParseWithRapidCbs("Hello {{user}}!", { userName: "Alice" })).toBeNull();
  });

  it("initializes real rcbs.wasm and renders CBS templates in compat mode", async () => {
    const ok = await ensureRapidCbsReady(wasmBytes);
    expect(ok).toBe(true);
    expect(isRapidCbsReady()).toBe(true);

    const out = tryParseWithRapidCbs("Hello {{user}}, I'm {{char}}! 2+3={{calc::2+3}}", {
      userName: "Alice",
      chara: "Bob",
    });
    expect(out).toBe("Hello Alice, I'm Bob! 2+3=5");
  });

  it("falls back to null when custom function blocks or local var maps are passed", async () => {
    await ensureRapidCbsReady(wasmBytes);
    expect(
      tryParseWithRapidCbs("{{getvar::x}}", { var: { x: "1" } }),
    ).toBeNull();
  });
});
