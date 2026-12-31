// @vitest-environment node

import { describe, expect, test } from "vitest";
import { splitLore } from "../../drivers/common/codecs/relationalCodecLore.ts";
import { storedMessageRelatedSchema } from "../../drivers/common/messageRelationSchemas.ts";
import { rebuildMessage } from "../../drivers/common/codecs/relationalCodecMessage.ts";
import {
  coreBoolean,
  coreNumber,
  nullableBoolean,
  nullableNumber,
} from "../../drivers/common/codecs/relationalCodecCore.ts";
import type { Illustration } from "../../shared/protocol/src/illustration.ts";

describe("splitLore numeric and boolean coercion", () => {
  test("coerces stringified, empty, and non-finite lorebook fields", () => {
    const entries = [
      {
        key: "hero",
        secondkey: "",
        insertorder: "100",
        comment: "stringified fields",
        content: "lore body",
        mode: "normal",
        alwaysActive: 1,
        selective: "false",
        activationPercent: "",
        bookVersion: "2",
        useRegex: "true",
      },
      {
        key: "villain",
        secondkey: "",
        insertorder: "",
        comment: "numeric string & non-finite",
        content: "lore body 2",
        mode: "normal",
        alwaysActive: false,
        selective: false,
        activationPercent: "75.5",
        bookVersion: Number.NaN,
        useRegex: 0,
      },
    ];

    const rows = splitLore({ character_id: "char-1" }, entries);
    expect(rows[0]).toMatchObject({
      insert_order: 100,
      always_active: true,
      selective: false,
      activation_percent: null,
      book_version: 2,
      use_regex: true,
    });
    expect(rows[1]).toMatchObject({
      insert_order: 0,
      activation_percent: 75.5,
      book_version: null,
      use_regex: false,
    });
  });
});

describe("relational codec scalar coercion", () => {
  test("preserves NUL-byte rejection while handling malformed legacy scalar values", () => {
    expect(nullableNumber("invalid")).toBeNull();
    expect(coreNumber("invalid", 42)).toBe(42);
    expect(nullableBoolean("maybe")).toBeNull();
    expect(coreBoolean("maybe", true)).toBe(true);
    expect(() => nullableNumber("12\0")).toThrow("includes \\0.");
    expect(() => nullableBoolean("true\0")).toThrow("includes \\0.");
  });
});

const BASE_STORED_MESSAGE_ROW = {
  id: "msg-1",
  role: "char",
  content_text: "Hello!",
  content_binary: null,
  saying_character_id: null,
  sent_time: 1_700_000_000_000,
  sender_name: null,
  other_user: null,
  disabled_scope: null,
  is_comment: null,
};

const ILLUSTRATION: Illustration = {
  id: "ill-1",
  token: "token-1",
  status: "complete",
  version: 1,
  sourceHash: "hash-1",
  executor: "app",
  runId: "run-1",
};

const VALID_STORED_RELATED = {
  attributes: [{ key: "illustrations", value: [ILLUSTRATION] }],
  generation: {
    model: "claude-4",
    generation_id: null,
    input_tokens: 120,
    output_tokens: undefined,
    max_context: null,
    stage1_time: 12.5,
    stage2_time: undefined,
    stage3_time: null,
    stage4_time: 4.25,
  },
  promptInfo: {
    prompt_name: "Main Preset",
  },
  promptToggles: [
    { toggle_key: "cot", toggle_value: "1" },
    { toggle_key: "empty", toggle_value: null },
  ],
  promptItems: [
    { payload: { role: "system", content: "Stay in character." } },
  ],
};

describe("storedMessageRelatedSchema and rebuildMessage", () => {
  test("rejects array-wrapped generation or promptInfo rows and malformed relation fields", () => {
    expect(
      storedMessageRelatedSchema.safeParse({
        generation: [{ model: "gpt-4o", input_tokens: 10 }],
      }).success,
    ).toBe(false);
    expect(
      storedMessageRelatedSchema.safeParse({
        promptInfo: [{ prompt_name: "Default" }],
      }).success,
    ).toBe(false);
    expect(
      storedMessageRelatedSchema.safeParse({
        generation: { model: "gpt-4o", input_tokens: "not-a-number" },
      }).success,
    ).toBe(false);
    expect(
      storedMessageRelatedSchema.safeParse({
        promptToggles: [{ toggle_key: 123, toggle_value: "on" }],
      }).success,
    ).toBe(false);
  });

  test("rebuilds generationInfo, promptInfo, and illustrations without leaking undefined as null or NaN", () => {
    const rebuilt = rebuildMessage(
      BASE_STORED_MESSAGE_ROW,
      VALID_STORED_RELATED,
    );
    expect(rebuilt.generationInfo).toEqual({
      model: "claude-4",
      inputTokens: 120,
      stageTiming: { stage1: 12.5, stage4: 4.25 },
    });
    expect(rebuilt.promptInfo).toEqual({
      promptName: "Main Preset",
      promptToggles: [
        { key: "cot", value: "1" },
        { key: "empty", value: null },
      ],
      promptText: [{ role: "system", content: "Stay in character." }],
    });
    expect(rebuilt.illustrations).toEqual([ILLUSTRATION]);
  });
});
