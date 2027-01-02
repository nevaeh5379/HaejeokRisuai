// @vitest-environment node
import { describe, expect, it } from "vitest";
import { messagePresetInfoSchema } from "@risuai/protocol/domain/restoreRecord.ts";

describe("messagePresetInfoSchema", () => {
  it("normalizes null and undefined promptToggle values to empty strings", () => {
    const parsed = messagePresetInfoSchema.parse({
      promptName: "Default",
      promptToggles: [
        { key: "textToggle", value: undefined },
        { key: "nullableToggle", value: null },
        { key: "enabledToggle", value: "ON" },
      ],
    });

    expect(parsed.promptToggles).toEqual([
      { key: "textToggle", value: "" },
      { key: "nullableToggle", value: "" },
      { key: "enabledToggle", value: "ON" },
    ]);
  });
});
