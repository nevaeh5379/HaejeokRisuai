// @vitest-environment node

import { describe, expect, test } from "vitest";
import { splitLore as splitSqliteLore } from "../../drivers/sqlite/codecs/relationalCodecLore.ts";
import {
  coreBoolean as sqliteCoreBoolean,
  coreNumber as sqliteCoreNumber,
  nullableBoolean as sqliteNullableBoolean,
  nullableNumber as sqliteNullableNumber,
} from "../../drivers/sqlite/codecs/relationalCodecCore.ts";
import { splitLore as splitPostgresLore } from "../../drivers/postgres/relationalCodecLore.ts";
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
