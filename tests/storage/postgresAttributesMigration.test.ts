import { createConnection } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { PostgresStorage } from "../../drivers/postgres/storage.ts";
import { runAttributesFallbackMigration } from "../../drivers/postgres/migrations/attributesFallback.ts";
import { encodeJsonValue } from "../../drivers/postgres/jsonCodec.ts";
import { parseKeyValue } from "../../frontend/ts/util/util.ts";

const POSTGRES_URL =
  process.env.TEST_POSTGRES_URL ??
  "postgresql://risuai:risuai@127.0.0.1:55432/risuaitest";

describe("parseKeyValue empty variable handling", () => {
  it("preserves empty values such as $1233= and values containing '='", () => {
    const parsed = parseKeyValue("$1233=\nfoo=bar=baz\n=ignored\nnoEquals\nempty=\n");
    expect(parsed).toEqual([
      ["$1233", ""],
      ["foo", "bar=baz"],
      ["empty", ""],
    ]);
  });
});

/**
 * Checks whether the configured PostgreSQL TCP endpoint accepts connections.
 * 설정된 PostgreSQL TCP 엔드포인트가 연결을 수락하는지 확인함.
 */
function isPostgresReachable(connectionUrl: string): Promise<boolean> {
  let host = "127.0.0.1";
  let port = 5432;
  try {
    const parsed = new URL(connectionUrl);
    host = parsed.hostname || host;
    port = parsed.port ? Number(parsed.port) : port;
  } catch {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

const requirePostgres = Boolean(process.env.CI || process.env.TEST_POSTGRES_URL);
const canRunPostgres =
  requirePostgres || (await isPostgresReachable(POSTGRES_URL));

describe.skipIf(!canRunPostgres)(
  "PostgreSQL script_state null/undefined and attributes fallback migration",
  () => {
  let storage: PostgresStorage;

  beforeAll(async () => {
    storage = new PostgresStorage(POSTGRES_URL);
    await storage.init();
  });

  afterAll(async () => {
    await storage.close();
  });

  it("stores empty string, null, number, boolean and skips undefined in chat.script_state", async () => {
    const character = await storage.character.create("ScriptState Tester");
    const chat = await storage.chat.create(character.id, "ScriptState Chat");

    await storage.chat.update(chat.id, {
      scriptstate: {
        $empty: "",
        $nil: null,
        $num: 42,
        $flag: true,
        // Runtime callers may pass undefined keys; they must be omitted, not crash or become "".
        $missing: undefined as unknown as string,
      },
    });

    const read = await storage.chat.read(chat.id, "scriptstate");
    expect(read.scriptstate).toEqual({
      $empty: "",
      $nil: null,
      $num: 42,
      $flag: true,
    });
    expect(Object.hasOwn(read.scriptstate ?? {}, "$missing")).toBe(false);
  });

  it("rejects newly written payloads containing NUL characters", async () => {
    const character = await storage.character.create("Nul Reject Char");
    const chat = await storage.chat.create(character.id, "Nul Reject Chat");

    await expect(
      storage.chat.update(chat.id, { name: "bad\0name" }),
    ).rejects.toThrow("includes \\0.");

    await expect(
      storage.chat.update(chat.id, { scriptstate: { $a: "bad\0val" } }),
    ).rejects.toThrow("includes \\0.");

    await expect(
      storage.character.update(character.id, {
        defaultVariables: "$1233=\0",
      }),
    ).rejects.toThrow("includes \\0.");
  });

  it("migrates legacy CHECK constraints and chat/character attributes fallbacks idempotently while stripping NULs", async () => {
    // Simulate a pre-migration database whose chat.script_state CHECK only allows text/number/boolean.
    await sql`
      ALTER TABLE chat.script_state
        DROP CONSTRAINT IF EXISTS script_state_value_type_check,
        DROP CONSTRAINT IF EXISTS script_state_value_columns_check,
        ADD CONSTRAINT legacy_value_type_check
          CHECK (value_type IN ('text', 'number', 'boolean')) NOT VALID
    `.execute(storage.db);

    const character = await storage.character.create("");
    const chat = await storage.chat.create(character.id, "");

    // Seed legacy fallback rows directly into character.attributes and chat.attributes.
    await storage.db
      .insertInto("character.attributes")
      .values([
        {
          character_id: character.id,
          key: "name",
          value: JSON.stringify(encodeJsonValue("Alice\0Bob")),
        },
        {
          character_id: character.id,
          key: "defaultVariables",
          value: JSON.stringify(encodeJsonValue("$1233=\0\nfoo=bar")),
        },
        {
          character_id: character.id,
          key: "tags",
          value: JSON.stringify(encodeJsonValue(["tag\0one", "tagtwo"])),
        },
        {
          character_id: character.id,
          key: "customTrueAttr",
          value: JSON.stringify(encodeJsonValue("keep-me")),
        },
      ])
      .execute();

    await storage.db
      .insertInto("chat.attributes")
      .values([
        {
          chat_id: chat.id,
          key: "name",
          value: JSON.stringify(encodeJsonValue("Legacy\0Chat")),
        },
        {
          chat_id: chat.id,
          key: "scriptstate",
          value: JSON.stringify(
            encodeJsonValue({
              $empty: "",
              $nil: null,
              $nul: "a\0b",
            }),
          ),
        },
        {
          chat_id: chat.id,
          key: "modules",
          value: JSON.stringify(encodeJsonValue(["mod\0a"])),
        },
        {
          chat_id: chat.id,
          key: "globalAuthorNoteId",
          value: JSON.stringify(encodeJsonValue("author-note-1")),
        },
      ])
      .execute();

    // First run migrates CHECK constraints and all legacy fallback rows.
    const firstRun = await runAttributesFallbackMigration(storage.db);
    expect(firstRun.chatRows).toBeGreaterThanOrEqual(3);
    expect(firstRun.characterRows).toBeGreaterThanOrEqual(3);

    // Verify migrated chat values.
    const migratedChat = await storage.chat.read(
      chat.id,
      "name",
      "scriptstate",
      "modules",
      "globalAuthorNoteId",
    );
    expect(migratedChat.name).toBe("LegacyChat");
    expect(migratedChat.scriptstate).toEqual({
      $empty: "",
      $nil: null,
      $nul: "ab",
    });
    expect(migratedChat.modules).toEqual(["moda"]);
    expect(migratedChat.globalAuthorNoteId).toBe("author-note-1");

    // Verify migrated character values.
    const migratedChar = await storage.character.read(
      character.id,
      "name",
      "defaultVariables",
      "tags",
    );
    expect(migratedChar.name).toBe("AliceBob");
    expect(migratedChar.defaultVariables).toBe("$1233=\nfoo=bar");
    expect(migratedChar.tags).toEqual(["tagone", "tagtwo"]);

    // Verify non-attribute fallback rows were deleted while true attributes remain.
    const remainingChatAttrs = await storage.db
      .selectFrom("chat.attributes")
      .select("key")
      .where("chat_id", "=", chat.id)
      .execute();
    expect(remainingChatAttrs.map((r) => r.key)).toEqual(["globalAuthorNoteId"]);

    const remainingCharAttrs = await storage.db
      .selectFrom("character.attributes")
      .select("key")
      .where("character_id", "=", character.id)
      .execute();
    expect(remainingCharAttrs.map((r) => r.key)).toEqual(["customTrueAttr"]);

    // Second run must be a no-op (idempotent).
    const secondRun = await runAttributesFallbackMigration(storage.db);
    expect(secondRun).toEqual({ chatRows: 0, characterRows: 0 });
  });

  it("does not overwrite newer canonical data with stale fallback rows", async () => {
    const character = await storage.character.create("Fresh Name");
    const chat = await storage.chat.create(character.id, "Fresh Chat");
    await storage.chat.update(chat.id, {
      scriptstate: { $current: "latest" },
    });

    await storage.db
      .insertInto("chat.attributes")
      .values([
        {
          chat_id: chat.id,
          key: "name",
          value: JSON.stringify(encodeJsonValue("Stale Fallback Name")),
        },
        {
          chat_id: chat.id,
          key: "scriptstate",
          value: JSON.stringify(encodeJsonValue({ $stale: "old" })),
        },
      ])
      .execute();

    await runAttributesFallbackMigration(storage.db);

    const read = await storage.chat.read(chat.id, "name", "scriptstate");
    expect(read.name).toBe("Fresh Chat");
    expect(read.scriptstate).toEqual({ $current: "latest" });
  });
});
