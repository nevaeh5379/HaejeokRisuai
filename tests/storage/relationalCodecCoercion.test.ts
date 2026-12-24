// @vitest-environment node

import { describe, expect, test } from "vitest";
import { splitLore as splitSqliteLore } from "../../drivers/sqlite/codecs/relationalCodecLore.ts";
import {
  rebuildMessage as rebuildSqliteMessage,
  storedMessageRelatedSchema as sqliteStoredMessageRelatedSchema,
} from "../../drivers/sqlite/codecs/relationalCodecMessage.ts";
import {
  coreBoolean as sqliteCoreBoolean,
  coreNumber as sqliteCoreNumber,
  nullableBoolean as sqliteNullableBoolean,
  nullableNumber as sqliteNullableNumber,
} from "../../drivers/sqlite/codecs/relationalCodecCore.ts";
import { splitLore as splitPostgresLore } from "../../drivers/postgres/relationalCodecLore.ts";
import {
  rebuildMessage as rebuildPostgresMessage,
  storedMessageRelatedSchema as postgresStoredMessageRelatedSchema,
} from "../../drivers/postgres/relationalCodecMessage.ts";
import {
  coreBoolean as postgresCoreBoolean,
  coreNumber as postgresCoreNumber,
  nullableBoolean as postgresNullableBoolean,
  nullableNumber as postgresNullableNumber,
} from "../../drivers/postgres/relationalCodecCore.ts";

describe("splitLore numeric and boolean coercion", () => {
  test("coerces stringified, empty, and non-finite lorebook fields in SQLite and PostgreSQL", () => {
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

    for (const splitLore of [splitSqliteLore, splitPostgresLore]) {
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
    }
  });
});

describe("relational codec scalar coercion", () => {
  test("preserves NUL-byte rejection while handling malformed legacy scalar values", () => {
    const codecs = [
      {
        nullableNumber: sqliteNullableNumber,
        coreNumber: sqliteCoreNumber,
        nullableBoolean: sqliteNullableBoolean,
        coreBoolean: sqliteCoreBoolean,
      },
      {
        nullableNumber: postgresNullableNumber,
        coreNumber: postgresCoreNumber,
        nullableBoolean: postgresNullableBoolean,
        coreBoolean: postgresCoreBoolean,
      },
    ];

    for (const codec of codecs) {
      expect(codec.nullableNumber("invalid")).toBeNull();
      expect(codec.coreNumber("invalid", 42)).toBe(42);
      expect(codec.nullableBoolean("maybe")).toBeNull();
      expect(codec.coreBoolean("maybe", true)).toBe(true);
      expect(() => codec.nullableNumber("12\0")).toThrow("includes \\0.");
      expect(() => codec.nullableBoolean("true\0")).toThrow("includes \\0.");
    }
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

const VALID_STORED_RELATED = {
  attributes: [{ key: "customFlag", value: true }],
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
    for (const schema of [
      sqliteStoredMessageRelatedSchema,
      postgresStoredMessageRelatedSchema,
    ]) {
      expect(
        schema.safeParse({
          generation: [{ model: "gpt-4o", input_tokens: 10 }],
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({ promptInfo: [{ prompt_name: "Default" }] }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          generation: { model: "gpt-4o", input_tokens: "not-a-number" },
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          promptToggles: [{ toggle_key: 123, toggle_value: "on" }],
        }).success,
      ).toBe(false);
    }
  });

  test("rebuilds generationInfo, promptInfo, and attributes without leaking undefined as null or NaN", () => {
    for (const rebuildMessage of [
      rebuildSqliteMessage,
      rebuildPostgresMessage,
    ]) {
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
      expect(rebuilt.customFlag).toBe(true);
    }
  });
});
