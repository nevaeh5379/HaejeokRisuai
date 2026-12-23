import { describe, expect, it } from "vitest";
import { getDistance } from "src/ts/parser/assetParse";

describe("assetParse fastest-levenshtein distance", () => {
  it("computes exact Levenshtein edit distances including Unicode and empty strings", () => {
    expect(getDistance("", "")).toBe(0);
    expect(getDistance("abc", "")).toBe(3);
    expect(getDistance("", "xyz")).toBe(3);
    expect(getDistance("kitten", "sitting")).toBe(3);
    expect(getDistance("smile_happy", "smilehappy")).toBe(1);
    expect(getDistance("캐릭터_표정", "캐릭터표정")).toBe(1);
  });
});
