// @vitest-environment node

import { describe, expect, it } from "vitest";
import { createPresetSettings } from "../../shared/protocol/domain/presetSchema.ts";

describe("presetSchema null optional fields", () => {
  it("preserves promptTemplate when optional fields are serialized as null", () => {
    const parsed = createPresetSettings({
      promptTemplate: [
        {
          type: "plain",
          type2: "main",
          text: "System prompt",
          role: "system",
          name: null,
        },
        {
          type: "authornote",
          innerFormat: null,
          defaultText: null,
          role2: null,
          name: null,
        },
        {
          type: "description",
          innerFormat: null,
          role2: null,
          name: null,
        },
        {
          type: "chat",
          rangeStart: 0,
          rangeEnd: "end",
          chatAsOriginalOnSystem: null,
          name: null,
        },
      ],
      regex: [
        {
          comment: "rule",
          in: "a",
          out: "b",
          type: "editoutput",
          flag: null,
          ableFlag: null,
        },
      ],
    });

    expect(parsed.promptTemplate).toHaveLength(4);
    expect(parsed.promptTemplate?.[1]).toEqual({
      type: "authornote",
      innerFormat: undefined,
      defaultText: undefined,
      role2: undefined,
      name: undefined,
    });
    expect(parsed.promptTemplate?.[3]).toEqual({
      type: "chat",
      rangeStart: 0,
      rangeEnd: "end",
      chatAsOriginalOnSystem: undefined,
      name: undefined,
    });
    expect(parsed.regex).toEqual([
      {
        comment: "rule",
        in: "a",
        out: "b",
        type: "editoutput",
        flag: undefined,
        ableFlag: undefined,
      },
    ]);
  });
});
