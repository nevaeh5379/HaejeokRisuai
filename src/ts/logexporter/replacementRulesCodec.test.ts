import { describe, it, expect } from "vitest";
import {
  REPLACEMENT_RULES_EXPORT_TYPE,
  REPLACEMENT_RULES_EXPORT_VERSION,
  buildReplacementRulesFilename,
  parseReplacementRulesJson,
  serializeReplacementRules,
} from "./replacementRulesCodec";
import type { ReplacementRule } from "./types";

describe("replacementRulesCodec", () => {
  it("serializes and parses rules in a round-trip with fresh UUIDs", () => {
    const source: ReplacementRule[] = [
      {
        id: "old-id-1",
        pattern: "foo",
        replacement: "bar",
        isRegex: false,
        isEnabled: true,
        flags: "g",
      },
      {
        id: "old-id-2",
        pattern: "\\d+",
        replacement: "[$&]",
        isRegex: true,
        isEnabled: false,
        flags: "gi",
      },
    ];

    const json = serializeReplacementRules(source);
    const parsedRaw = JSON.parse(json);
    expect(parsedRaw.version).toBe(REPLACEMENT_RULES_EXPORT_VERSION);
    expect(parsedRaw.type).toBe(REPLACEMENT_RULES_EXPORT_TYPE);
    expect(parsedRaw.rules).toHaveLength(2);

    const restored = parseReplacementRulesJson(json);
    expect(restored).toHaveLength(2);
    expect(restored[0]).toMatchObject({
      pattern: "foo",
      replacement: "bar",
      isRegex: false,
      isEnabled: true,
      flags: "g",
    });
    expect(restored[1]).toMatchObject({
      pattern: "\\d+",
      replacement: "[$&]",
      isRegex: true,
      isEnabled: false,
      flags: "gi",
    });
    expect(restored[0].id).not.toBe("old-id-1");
    expect(restored[1].id).not.toBe("old-id-2");
    expect(restored[0].id).not.toBe(restored[1].id);
  });

  it("supports plain array JSON, replacementRules wrapper, and UTF-8 BOM", () => {
    const plain = `\uFEFF${JSON.stringify([{ pattern: "a" }])}`;
    const fromPlain = parseReplacementRulesJson(plain);
    expect(fromPlain).toHaveLength(1);
    expect(fromPlain[0]).toMatchObject({
      pattern: "a",
      replacement: "",
      isRegex: false,
      isEnabled: true,
      flags: "g",
    });

    const wrapped = JSON.stringify({
      replacementRules: [{ pattern: "x", replacement: "y", isRegex: true }],
    });
    const fromWrapped = parseReplacementRulesJson(wrapped);
    expect(fromWrapped).toHaveLength(1);
    expect(fromWrapped[0]).toMatchObject({
      pattern: "x",
      replacement: "y",
      isRegex: true,
      isEnabled: true,
      flags: "g",
    });
  });

  it("throws descriptive errors on invalid JSON or schema", () => {
    expect(() => parseReplacementRulesJson("{invalid")).toThrow(
      "JSON 파일을 파싱할 수 없습니다.",
    );
    expect(() => parseReplacementRulesJson("{}")).toThrow(
      "유효한 치환 규칙 JSON 형식이 아닙니다.",
    );
    expect(() => parseReplacementRulesJson("[]")).toThrow(
      "가져올 치환 규칙이 없습니다.",
    );
    expect(() =>
      parseReplacementRulesJson(JSON.stringify([{ pattern: 123 }])),
    ).toThrow("1번째 규칙의 pattern이 문자열이 아닙니다.");
    expect(() =>
      parseReplacementRulesJson(
        JSON.stringify([{ pattern: "a", replacement: 456 }]),
      ),
    ).toThrow("1번째 규칙의 replacement가 문자열이 아닙니다.");
  });

  it("builds a timestamped json filename", () => {
    const name = buildReplacementRulesFilename(new Date(2026, 11, 14, 9, 5, 3));
    expect(name).toBe("Risu_Replacement_Rules_20261214_090503.json");
  });
});
