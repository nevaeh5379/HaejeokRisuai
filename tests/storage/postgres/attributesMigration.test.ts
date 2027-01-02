import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import type { PostgresStorage } from "../../../drivers/postgres/storage.ts";
import { runAttributesFallbackMigration } from "../../../drivers/postgres/migrations/attributesFallback.ts";
import { encodeJsonValue } from "../../../drivers/postgres/jsonCodec.ts";
import { parseKeyValue } from "../../../frontend/ts/util/util.ts";
import {
  TEST_POSTGRES_URL,
  isPostgresReachable,
  openPostgresStorage,
  type StorageTestHandle,
} from "../helpers/storageDrivers.ts";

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

const requirePostgres = Boolean(process.env.CI || process.env.TEST_POSTGRES_URL);
const canRunPostgres =
  requirePostgres || (await isPostgresReachable(TEST_POSTGRES_URL));

/**
 * Replaces current script_state CHECK constraints with a legacy constraint set
 * that only allows text, number, and boolean values.
 * 현재 script_state CHECK 제약 조건을 text, number, boolean만 허용하는
 * 레거시 제약 조건으로 교체함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 */
async function installLegacyScriptStateCheck(
  storage: PostgresStorage,
): Promise<void> {
  await sql`
    ALTER TABLE chat.script_state
      DROP CONSTRAINT IF EXISTS script_state_value_type_check,
      DROP CONSTRAINT IF EXISTS script_state_value_columns_check,
      ADD CONSTRAINT legacy_value_type_check
        CHECK (value_type IN ('text', 'number', 'boolean')) NOT VALID
  `.execute(storage.db);
}

/**
 * Seeds legacy fallback attribute rows for one character.
 * 캐릭터 하나에 레거시 폴백 attribute 행을 시드함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 * @param characterId - Target character identifier. 대상 캐릭터 식별자.
 */
async function seedLegacyCharacterFallbackRows(
  storage: PostgresStorage,
  characterId: string,
): Promise<void> {
  await storage.db
    .insertInto("character.attributes")
    .values([
      {
        character_id: characterId,
        key: "name",
        value: JSON.stringify(encodeJsonValue("Alice\0Bob")),
      },
      {
        character_id: characterId,
        key: "defaultVariables",
        value: JSON.stringify(encodeJsonValue("$1233=\0\nfoo=bar")),
      },
      {
        character_id: characterId,
        key: "tags",
        value: JSON.stringify(encodeJsonValue(["tag\0one", "tagtwo"])),
      },
      {
        character_id: characterId,
        key: "customTrueAttr",
        value: JSON.stringify(encodeJsonValue("keep-me")),
      },
    ])
    .execute();
}

/**
 * Seeds legacy fallback attribute rows for one chat.
 * 채팅 하나에 레거시 폴백 attribute 행을 시드함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 * @param chatId - Target chat identifier. 대상 채팅 식별자.
 */
async function seedLegacyChatFallbackRows(
  storage: PostgresStorage,
  chatId: string,
): Promise<void> {
  await storage.db
    .insertInto("chat.attributes")
    .values([
      {
        chat_id: chatId,
        key: "name",
        value: JSON.stringify(encodeJsonValue("Legacy\0Chat")),
      },
      {
        chat_id: chatId,
        key: "scriptstate",
        value: JSON.stringify(
          encodeJsonValue({ $empty: "", $nil: null, $nul: "a\0b" }),
        ),
      },
      {
        chat_id: chatId,
        key: "modules",
        value: JSON.stringify(encodeJsonValue(["mod\0a"])),
      },
      {
        chat_id: chatId,
        key: "globalAuthorNoteId",
        value: JSON.stringify(encodeJsonValue("author-note-1")),
      },
    ])
    .execute();
}

/**
 * Seeds legacy fallback attribute rows for one character and chat.
 * 캐릭터와 채팅 하나에 레거시 폴백 attribute 행을 시드함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 * @param characterId - Target character identifier. 대상 캐릭터 식별자.
 * @param chatId - Target chat identifier. 대상 채팅 식별자.
 */
async function seedLegacyFallbackRows(
  storage: PostgresStorage,
  characterId: string,
  chatId: string,
): Promise<void> {
  await seedLegacyCharacterFallbackRows(storage, characterId);
  await seedLegacyChatFallbackRows(storage, chatId);
}

/**
 * Verifies canonical columns and remaining attributes after fallback migration.
 * 폴백 마이그레이션 이후 정규 컬럼과 잔존 attributes 행을 검증함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 * @param characterId - Migrated character identifier. 마이그레이션된 캐릭터 식별자.
 * @param chatId - Migrated chat identifier. 마이그레이션된 채팅 식별자.
 */
async function expectMigratedFallbackState(
  storage: PostgresStorage,
  characterId: string,
  chatId: string,
): Promise<void> {
  const migratedChat = await storage.chat.read(
    chatId,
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

  const migratedChar = await storage.character.read(
    characterId,
    "name",
    "defaultVariables",
    "tags",
  );
  expect(migratedChar.name).toBe("AliceBob");
  expect(migratedChar.defaultVariables).toBe("$1233=\nfoo=bar");
  expect(migratedChar.tags).toEqual(["tagone", "tagtwo"]);

  const remainingChatAttrs = await storage.db
    .selectFrom("chat.attributes")
    .select("key")
    .where("chat_id", "=", chatId)
    .execute();
  expect(remainingChatAttrs.map((r) => r.key)).toEqual(["globalAuthorNoteId"]);

  const remainingCharAttrs = await storage.db
    .selectFrom("character.attributes")
    .select("key")
    .where("character_id", "=", characterId)
    .execute();
  expect(remainingCharAttrs.map((r) => r.key)).toEqual(["customTrueAttr"]);
}

/**
 * Verifies scalar types persist and an undefined runtime key is omitted.
 * 스칼라 타입 저장과 런타임 undefined 키 생략 동작을 검증함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 */
async function verifyScriptStateScalars(storage: PostgresStorage): Promise<void> {
  const character = await storage.character.create("ScriptState Tester");
  const chat = await storage.chat.create(character.id, "ScriptState Chat");

  const scriptstate: Record<
    string,
    string | number | boolean | null | undefined
  > = {
    $empty: "",
    $nil: null,
    $num: 42,
    $flag: true,
    // Runtime callers may pass undefined keys; they must be omitted, not crash or become "".
    $missing: undefined,
  };
  await storage.chat.update(chat.id, { scriptstate });

  const read = await storage.chat.read(chat.id, "scriptstate");
  expect(read.scriptstate).toEqual({
    $empty: "",
    $nil: null,
    $num: 42,
    $flag: true,
  });
  expect(Object.hasOwn(read.scriptstate ?? {}, "$missing")).toBe(false);
}

/**
 * Verifies payloads containing NUL bytes are rejected on write.
 * NUL 문자를 포함한 페이로드가 쓰기 시 거부되는지 검증함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 */
async function verifyNulRejection(storage: PostgresStorage): Promise<void> {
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
}

/**
 * Verifies legacy fallback migration runs cleanly and idempotently.
 * 레거시 폴백 마이그레이션이 정상적이고 멱등하게 실행되는지 검증함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 */
async function verifyFallbackMigrationIdempotence(
  storage: PostgresStorage,
): Promise<void> {
  await installLegacyScriptStateCheck(storage);
  const character = await storage.character.create("");
  const chat = await storage.chat.create(character.id, "");
  await seedLegacyFallbackRows(storage, character.id, chat.id);

  const firstRun = await runAttributesFallbackMigration(storage.db);
  expect(firstRun.chatRows).toBeGreaterThanOrEqual(3);
  expect(firstRun.characterRows).toBeGreaterThanOrEqual(3);

  await expectMigratedFallbackState(storage, character.id, chat.id);

  const secondRun = await runAttributesFallbackMigration(storage.db);
  expect(secondRun).toEqual({ chatRows: 0, characterRows: 0 });
}

/**
 * Verifies stale fallback rows never overwrite newer canonical chat columns.
 * 오래된 폴백 행이 최신 정규 채팅 컬럼을 덮어쓰지 않는지 검증함.
 *
 * @param storage - Active PostgreSQL storage handle. 활성 PostgreSQL 저장소 핸들.
 */
async function verifyStaleFallbackDoesNotOverwrite(
  storage: PostgresStorage,
): Promise<void> {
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
}

describe.skipIf(!canRunPostgres)(
  "PostgreSQL script_state null/undefined and attributes fallback migration",
  () => {
  let storage: PostgresStorage;
  let handle: StorageTestHandle<PostgresStorage> | undefined;

  beforeAll(async () => {
    handle = await openPostgresStorage();
    storage = handle.storage;
  });

  afterAll(async () => {
    await handle?.close();
  });

  it("stores empty string, null, number, boolean and skips undefined in chat.script_state", () =>
    verifyScriptStateScalars(storage));

  it("rejects newly written payloads containing NUL characters", () =>
    verifyNulRejection(storage));

  it("migrates legacy CHECK constraints and chat/character attributes fallbacks idempotently while stripping NULs", () =>
    verifyFallbackMigrationIdempotence(storage));

  it("does not overwrite newer canonical data with stale fallback rows", () =>
    verifyStaleFallbackDoesNotOverwrite(storage));
});
