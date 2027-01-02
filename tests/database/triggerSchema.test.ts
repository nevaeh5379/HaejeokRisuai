// @vitest-environment node
import { describe, expect, it } from "vitest";
import { storedModulePayloadSchema } from "@risuai/protocol/domain/moduleSchema.ts";
import { triggerscriptSchema } from "@risuai/protocol/domain/triggerSchema.ts";

describe("triggerscriptSchema lowLevelAccess normalization", () => {
  const baseTrigger = {
    comment: "Legacy module trigger",
    type: "start" as const,
    conditions: [],
    effect: [{ type: "triggerlua" as const, code: "return true" }],
  };

  it("normalizes legacy stringified boolean lowLevelAccess values", () => {
    expect(
      triggerscriptSchema.parse({ ...baseTrigger, lowLevelAccess: "true" })
        .lowLevelAccess,
    ).toBe(true);
    expect(
      triggerscriptSchema.parse({ ...baseTrigger, lowLevelAccess: "1" })
        .lowLevelAccess,
    ).toBe(true);
    expect(
      triggerscriptSchema.parse({ ...baseTrigger, lowLevelAccess: "false" })
        .lowLevelAccess,
    ).toBe(false);
    expect(
      triggerscriptSchema.parse({ ...baseTrigger, lowLevelAccess: "0" })
        .lowLevelAccess,
    ).toBe(false);
    expect(
      triggerscriptSchema.parse({ ...baseTrigger, lowLevelAccess: "" })
        .lowLevelAccess,
    ).toBe(false);
    expect(
      triggerscriptSchema.parse({ ...baseTrigger, lowLevelAccess: true })
        .lowLevelAccess,
    ).toBe(true);
  });

  it("accepts stored modules whose triggers contain string lowLevelAccess", () => {
    const parsed = storedModulePayloadSchema.parse({
      id: "legacy-mod",
      name: "Legacy Module",
      trigger: [{ ...baseTrigger, lowLevelAccess: "true" }],
    });
    expect(parsed.trigger?.[0]?.lowLevelAccess).toBe(true);
  });
});
