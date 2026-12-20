import { sql, type Kysely, type Transaction, type Updateable } from "kysely";
import type { CharacterUpdate } from "../../../shared/protocol/domain/character.ts";
import type { ChatUpdate } from "../../../shared/protocol/domain/chat.ts";
import type { CharactersTable } from "../../../shared/protocol/tables/character.ts";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import { decodeJsonValue } from "../jsonCodec.ts";
import { characterPatch } from "../patch/character/index.ts";
import { chatPatch } from "../patch/chat/index.ts";
import { CHAT_RELATIONS } from "../patch/chat/relation.ts";
import type { Rows as ChatRelationRows } from "../patch/chat/relation.ts";
import type { Rows as CharacterRelationRows } from "../patch/character/relation.ts";
import {
  CHARACTER_FIELD_COLUMNS,
  CHARACTER_RELATIONS,
  CHAT_FIELD_STORAGE,
} from "../relationalCodec.ts";
import type { ChatFieldStorage } from "../relationalCodec.ts";
import type { PostgresDatabase } from "../type.ts";
import { insertBatched, namespaceLogger } from "../domains/shared.ts";
import { typedKeys } from "../utils/keys.ts";

const migrationLog = namespaceLogger("migration");

const NON_ATTRIBUTE_CHAT_KEYS: readonly string[] = Object.entries(
  CHAT_FIELD_STORAGE,
)
  .filter(([, storage]) => storage.kind !== "attribute")
  .map(([key]) => key);

const NON_ATTRIBUTE_CHARACTER_KEYS: readonly string[] = [
  ...Object.keys(CHARACTER_FIELD_COLUMNS),
  ...Object.keys(CHARACTER_RELATIONS),
  "characters",
  "characterTalks",
  "characterActive",
];

const NON_NULLABLE_CHAT_COLUMNS = new Set<string>(["name", "note"]);
const NON_NULLABLE_CHARACTER_COLUMNS = new Set<string>([
  "name",
  "first_message",
]);

/** Cast-free keyed lookup over the chat field storage schema constant. */
const CHAT_STORAGE_BY_KEY = new Map<string, ChatFieldStorage>(
  Object.entries(CHAT_FIELD_STORAGE),
);

/** Identity columns never projected from fallback attribute rows. */
const CHAT_FALLBACK_SKIP_KEYS = new Set(["id", "characterId", "position"]);

/** Group array attributes collected for `character.group_members`. */
const GROUP_ARRAY_KEYS = new Set([
  "characters",
  "characterTalks",
  "characterActive",
]);

/** One legacy fallback attribute row read from `*.attributes`. */
type FallbackAttrRow = { key: string; value: JsonValue };

/** Normalized `chat.script_state` scalar map. */
type ScriptStateMap = Record<string, string | number | boolean | null>;

/** Group array payload collected while reading character fallback rows. */
type CharacterFallbackGroups = {
  characters?: string[];
  talks?: number[];
  active?: boolean[];
};

function setProperty(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * Recursively strips NUL (`\0`) characters from strings, arrays, and plain object
 * keys and values so legacy fallback rows can be migrated into typed PostgreSQL
 * columns and relation tables.
 * 레거시 폴백 행을 타입이 지정된 PostgreSQL 컬럼과 관계 테이블로 이관할 수 있도록
 * 문자열, 배열, 일반 객체의 키와 값에서 NUL(`\0`) 문자를 재귀적으로 제거합니다.
 *
 * @param value - Decoded legacy attribute value. 디코딩된 레거시 속성 값입니다.
 * @returns Sanitized value free of NUL characters. NUL 문자가 제거된 값입니다.
 */
export function stripNul(
  value: JsonValue | undefined,
): JsonValue | undefined {
  if (value === undefined) return undefined;
  return stripNulValue(value);
}

function stripNulValue(value: JsonValue): JsonValue {
  if (typeof value === "string") {
    return value.replaceAll("\0", "");
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripNulValue(item));
  }
  if (value && typeof value === "object") {
    const cleaned: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      cleaned[key.replaceAll("\0", "")] = stripNulValue(item);
    }
    return cleaned;
  }
  return value;
}

/** Decode one legacy attribute value and strip NUL characters from it. */
function decodeFallbackAttr(value: JsonValue): JsonValue | undefined {
  return stripNul(parseJsonValue(decodeJsonValue(value)) ?? undefined);
}

/**
 * Normalizes a legacy `scriptstate` object so every entry is a supported
 * `chat.script_state` scalar (`string | number | boolean | null`). Entries whose
 * value is `undefined` are omitted; unsupported legacy values are stringified to
 * avoid data loss during migration.
 * 레거시 `scriptstate` 객체를 `chat.script_state`가 지원하는 스칼라 타입
 * (`string | number | boolean | null`)으로 정규화합니다. `undefined` 항목은 생략하고,
 * 마이그레이션 중 데이터 유실을 막기 위해 비정형 레거시 값은 문자열로 변환합니다.
 *
 * @param raw - Sanitized legacy scriptstate value. NUL이 제거된 레거시 scriptstate 값입니다.
 * @returns Normalized scriptstate record, or `null` if input is not an object. 정규화된 scriptstate 객체이며 입력이 객체가 아니면 `null`입니다.
 */
function normalizeLegacyScriptState(
  raw: JsonValue | undefined,
): ScriptStateMap | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const normalized: ScriptStateMap = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      normalized[key] = value;
    } else if (
      typeof value === "string" ||
      typeof value === "boolean" ||
      value === null
    ) {
      normalized[key] = value;
    } else {
      normalized[key] = JSON.stringify(value);
    }
  }
  return normalized;
}

/**
 * Ensures `chat.script_state` and `cold.chat_script_state` CHECK constraints
 * allow `value_type = 'null'` on pre-existing databases.
 * 기존 데이터베이스의 `chat.script_state`와 `cold.chat_script_state` CHECK 제약 조건이
 * `value_type = 'null'`을 허용하도록 갱신합니다.
 *
 * @param db - Kysely PostgreSQL database instance. Kysely PostgreSQL 데이터베이스 인스턴스입니다.
 */
export async function migrateScriptStateNullConstraint(
  db: Kysely<PostgresDatabase>,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const chatConstraints = await sql<{ conname: string; def: string }>`
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'chat.script_state'::regclass
        AND contype = 'c'
    `.execute(trx);

    const needsChatUpdate = chatConstraints.rows.some(
      (row) => !row.def.includes("'null'"),
    );

    if (needsChatUpdate) {
      for (const row of chatConstraints.rows) {
        await sql`
          ALTER TABLE chat.script_state DROP CONSTRAINT IF EXISTS ${sql.id(row.conname)}
        `.execute(trx);
      }
      await sql`
        ALTER TABLE chat.script_state
          ADD CONSTRAINT script_state_value_type_check
            CHECK (value_type IN ('text', 'number', 'boolean', 'null')),
          ADD CONSTRAINT script_state_value_columns_check
            CHECK (
              (value_type = 'text' AND text_value IS NOT NULL AND number_value IS NULL AND boolean_value IS NULL)
              OR (value_type = 'number' AND text_value IS NULL AND number_value IS NOT NULL AND boolean_value IS NULL)
              OR (value_type = 'boolean' AND text_value IS NULL AND number_value IS NULL AND boolean_value IS NOT NULL)
              OR (value_type = 'null' AND text_value IS NULL AND number_value IS NULL AND boolean_value IS NULL)
            )
      `.execute(trx);
      migrationLog.info("migrated chat.script_state CHECK constraints for null");
    }

    const coldConstraints = await sql<{ conname: string; def: string }>`
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'cold.chat_script_state'::regclass
        AND contype = 'c'
    `.execute(trx);

    const needsColdUpdate = coldConstraints.rows.some(
      (row) => !row.def.includes("'null'"),
    );

    if (needsColdUpdate) {
      for (const row of coldConstraints.rows) {
        await sql`
          ALTER TABLE cold.chat_script_state DROP CONSTRAINT IF EXISTS ${sql.id(row.conname)}
        `.execute(trx);
      }
      await sql`
        ALTER TABLE cold.chat_script_state
          ADD CONSTRAINT cold_chat_script_state_value_type_check
            CHECK (value_type IN ('text', 'number', 'boolean', 'null'))
      `.execute(trx);
      migrationLog.info(
        "migrated cold.chat_script_state CHECK constraints for null",
      );
    }
  });
}

/** Group fallback rows by their owner id, preserving first-seen order. */
function groupFallbackRows<TRow extends FallbackAttrRow>(
  rows: readonly TRow[],
  idOf: (row: TRow) => string,
): Map<string, TRow[]> {
  const groups = new Map<string, TRow[]>();
  for (const row of rows) {
    const id = idOf(row);
    const list = groups.get(id);
    if (list) list.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

/** True when a fallback chat key is projected into columns or relations. */
function isProjectedChatKey(key: string): boolean {
  const storage = CHAT_STORAGE_BY_KEY.get(key);
  if (!storage) return false;
  if (storage.kind === "attribute" || storage.kind === "branch") return false;
  return !CHAT_FALLBACK_SKIP_KEYS.has(key);
}

/** Build the `chatPatch` input from legacy chat fallback attribute rows. */
function buildChatFallbackPatch(attrRows: readonly FallbackAttrRow[]): ChatUpdate {
  const patch: ChatUpdate = {};
  for (const attr of attrRows) {
    if (!isProjectedChatKey(attr.key)) continue;

    const decoded = decodeFallbackAttr(attr.value);
    if (decoded === undefined) continue;

    if (attr.key === "scriptstate") {
      const normalized = normalizeLegacyScriptState(decoded);
      if (normalized) patch.scriptstate = normalized;
    } else {
      setProperty(patch, attr.key, decoded);
    }
  }
  return patch;
}

/** Collect one group array attribute into the group payload. */
function collectGroupArray(
  groups: CharacterFallbackGroups,
  key: string,
  decoded: JsonValue,
): void {
  if (!Array.isArray(decoded)) return;
  if (key === "characters") {
    groups.characters = decoded.map((item) => String(item));
  } else if (key === "characterTalks") {
    groups.talks = decoded.map((item) => Number(item));
  } else {
    groups.active = decoded.map((item) => Boolean(item));
  }
}

/** Build the `characterPatch` input plus group arrays from fallback rows. */
function buildCharacterFallbackPatch(attrRows: readonly FallbackAttrRow[]): {
  patch: CharacterUpdate;
  groups: CharacterFallbackGroups;
} {
  const patch: CharacterUpdate = {};
  const groups: CharacterFallbackGroups = {};
  for (const attr of attrRows) {
    const decoded = decodeFallbackAttr(attr.value);
    if (decoded === undefined) continue;

    if (GROUP_ARRAY_KEYS.has(attr.key)) {
      collectGroupArray(groups, attr.key, decoded);
      continue;
    }
    if (
      Object.hasOwn(CHARACTER_FIELD_COLUMNS, attr.key) ||
      Object.hasOwn(CHARACTER_RELATIONS, attr.key)
    ) {
      setProperty(patch, attr.key, decoded);
    }
  }
  return { patch, groups };
}

/** True when an empty column slot accepts a non-empty string value. */
function acceptsStringFill(existing: unknown, incoming: unknown): boolean {
  return (
    (existing === "" || existing == null) &&
    typeof incoming === "string" &&
    incoming.length > 0
  );
}

/**
 * Only fill canonical columns when the current column is empty/null so
 * newer writes made after fallback removal are never overwritten.
 */
async function updateChatColumns(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  existingOf: (column: keyof ChatsTable) => unknown,
  columns: Updateable<ChatsTable>,
): Promise<void> {
  const columnUpdate: Updateable<ChatsTable> = {};
  for (const column of typedKeys(columns)) {
    const incoming = columns[column];
    const existing = existingOf(column);
    if (NON_NULLABLE_CHAT_COLUMNS.has(column)) {
      if (acceptsStringFill(existing, incoming)) {
        Object.assign(columnUpdate, { [column]: incoming });
      }
    } else if (existing == null && incoming != null) {
      Object.assign(columnUpdate, { [column]: incoming });
    }
  }

  if (Object.keys(columnUpdate).length > 0) {
    await trx
      .updateTable("chat.chats")
      .set({ ...columnUpdate, updated_at: sql`now()` })
      .where("id", "=", chatId)
      .execute();
  }
}

/** Character counterpart of {@link updateChatColumns}. */
async function updateCharacterColumns(
  trx: Transaction<PostgresDatabase>,
  characterId: string,
  existingOf: (column: keyof CharactersTable) => unknown,
  columns: Updateable<CharactersTable>,
): Promise<void> {
  const columnUpdate: Updateable<CharactersTable> = {};
  for (const column of typedKeys(columns)) {
    const incoming = columns[column];
    const existing = existingOf(column);
    if (NON_NULLABLE_CHARACTER_COLUMNS.has(column)) {
      if (acceptsStringFill(existing, incoming)) {
        Object.assign(columnUpdate, { [column]: incoming });
      }
    } else if (existing == null && incoming != null) {
      Object.assign(columnUpdate, { [column]: incoming });
    }
  }

  if (Object.keys(columnUpdate).length > 0) {
    await trx
      .updateTable("character.characters")
      .set({ ...columnUpdate, updated_at: sql`now()` })
      .where("id", "=", characterId)
      .execute();
  }
}

/** One `chat.memory` row batch produced by the hypa relation mappers. */
type ChatMemoryRowList = NonNullable<ChatRelationRows["hypaV2Data"]>;

async function insertChatMemoryRows(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  key: "hypaV2Data" | "hypaV3Data",
  memoryRows: ChatMemoryRowList,
): Promise<void> {
  const memoryType = key === "hypaV2Data" ? "hypa-v2" : "hypa-v3";
  const existingMemory = await trx
    .selectFrom("chat.memory")
    .select("chat_id")
    .where("chat_id", "=", chatId)
    .where("memory_type", "=", memoryType)
    .executeTakeFirst();
  if (existingMemory) return;
  await insertBatched(trx, "chat.memory", memoryRows);
}

/** Insert every missing `chat.*` relation batch produced by the patch. */
async function insertMissingChatRelations(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  relations: ChatRelationRows,
): Promise<void> {
  for (const key of typedKeys(relations)) {
    if (key === "hypaV2Data" || key === "hypaV3Data") {
      const memoryRows = relations[key];
      if (!memoryRows?.length) continue;
      await insertChatMemoryRows(trx, chatId, key, memoryRows);
      continue;
    }

    const relationRows = relations[key];
    if (!relationRows?.length) continue;

    const { table } = CHAT_RELATIONS[key];
    const existingRow = await trx
      .selectFrom(table)
      .select("chat_id")
      .where("chat_id", "=", chatId)
      .limit(1)
      .executeTakeFirst();
    if (!existingRow) {
      await insertBatched(trx, table, relationRows);
    }
  }
}

/** Shift asset positions past the rows already stored for one character. */
async function shiftAssetPositions(
  trx: Transaction<PostgresDatabase>,
  characterId: string,
  rows: { position?: number }[],
): Promise<void> {
  const remaining = await trx
    .selectFrom("character.assets")
    .select((eb) => eb.fn.max<number>("position").as("position"))
    .where("character_id", "=", characterId)
    .executeTakeFirstOrThrow();
  const offset =
    (Number.isFinite(remaining.position) ? remaining.position : -1) + 1;
  if (offset <= 0) return;
  for (const row of rows) {
    if (typeof row.position === "number") row.position += offset;
  }
}

type CharacterRelationKey = keyof CharacterRelationRows;
type CharacterRelationRowList = NonNullable<
  CharacterRelationRows[CharacterRelationKey]
>;

async function insertCharacterRelationRows(
  trx: Transaction<PostgresDatabase>,
  characterId: string,
  key: CharacterRelationKey,
  relationRows: CharacterRelationRowList,
): Promise<void> {
  const relation = CHARACTER_RELATIONS[key];
  let query = trx
    .selectFrom(relation.table)
    .select(sql.ref("character_id").as("character_id"))
    .where(sql.ref("character_id"), "=", characterId);
  if ("discriminator" in relation) {
    query = query.where(
      sql.ref(relation.discriminator[0]),
      "=",
      relation.discriminator[1],
    );
  }
  const existingRow = await query.limit(1).executeTakeFirst();
  if (existingRow) return;

  if (relation.table === "character.assets") {
    await shiftAssetPositions(trx, characterId, relationRows);
  }

  await insertBatched(trx, relation.table, relationRows);
}

/** Insert every missing `character.*` relation batch produced by the patch. */
async function insertMissingCharacterRelations(
  trx: Transaction<PostgresDatabase>,
  characterId: string,
  relations: CharacterRelationRows,
): Promise<void> {
  for (const key of typedKeys(relations)) {
    const relationRows = relations[key];
    if (!relationRows?.length) continue;
    await insertCharacterRelationRows(trx, characterId, key, relationRows);
  }
}

/** Insert group members once per group character, when none exist yet. */
async function insertGroupMembersIfAbsent(
  trx: Transaction<PostgresDatabase>,
  characterId: string,
  groups: CharacterFallbackGroups,
): Promise<void> {
  const groupCharacters = groups.characters;
  if (!groupCharacters || groupCharacters.length === 0) return;

  const existingMember = await trx
    .selectFrom("character.group_members")
    .select("group_id")
    .where("group_id", "=", characterId)
    .limit(1)
    .executeTakeFirst();
  if (existingMember) return;

  const memberRows = groupCharacters.map((memberId, position) => ({
    group_id: characterId,
    position,
    character_id: memberId,
    talk_weight: groups.talks?.[position] ?? 0,
    active: groups.active?.[position] ?? true,
  }));
  await insertBatched(trx, "character.group_members", memberRows);
}

/**
 * Migrates legacy non-attribute fallback rows stored in `chat.attributes` into
 * their canonical `chat.chats` columns and `chat.*` relation tables, stripping
 * NUL characters from legacy values and removing migrated fallback rows.
 * `chat.attributes`에 남아 있는 레거시 비-속성 폴백 행을 본래 `chat.chats` 컬럼과
 * `chat.*` 관계 테이블로 이관하고, 레거시 값의 NUL 문자를 제거한 뒤 폴백 행을 삭제합니다.
 */
async function migrateChatFallbackGroup(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  attrRows: readonly FallbackAttrRow[],
): Promise<void> {
  const currentChat = await trx
    .selectFrom("chat.chats")
    .selectAll()
    .where("id", "=", chatId)
    .executeTakeFirst();
  const keys = attrRows.map((row) => row.key);
  if (!currentChat) {
    await trx
      .deleteFrom("chat.attributes")
      .where("chat_id", "=", chatId)
      .where("key", "in", keys)
      .execute();
    return;
  }

  const encoded = chatPatch(chatId, buildChatFallbackPatch(attrRows));
  await updateChatColumns(
    trx,
    chatId,
    (column) => currentChat[column],
    encoded.columns,
  );
  await insertMissingChatRelations(trx, chatId, encoded.relations);

  await trx
    .deleteFrom("chat.attributes")
    .where("chat_id", "=", chatId)
    .where("key", "in", keys)
    .execute();
}

/**
 * Migrates legacy non-attribute fallback rows stored in `character.attributes`
 * into their canonical `character.characters` columns and `character.*` relation
 * tables, stripping NUL characters and removing migrated fallback rows.
 * `character.attributes`에 남아 있는 레거시 비-속성 폴백 행을 본래 `character.characters`
 * 컬럼과 `character.*` 관계 테이블로 이관하고, NUL 문자를 제거한 뒤 폴백 행을 삭제합니다.
 */
async function migrateCharacterFallbackGroup(
  trx: Transaction<PostgresDatabase>,
  characterId: string,
  attrRows: readonly FallbackAttrRow[],
): Promise<void> {
  const currentCharacter = await trx
    .selectFrom("character.characters")
    .selectAll()
    .where("id", "=", characterId)
    .executeTakeFirst();
  const keys = attrRows.map((row) => row.key);
  if (!currentCharacter) {
    await trx
      .deleteFrom("character.attributes")
      .where("character_id", "=", characterId)
      .where("key", "in", keys)
      .execute();
    return;
  }

  const { patch, groups } = buildCharacterFallbackPatch(attrRows);
  const encoded = characterPatch(characterId, patch);
  await updateCharacterColumns(
    trx,
    characterId,
    (column) => currentCharacter[column],
    encoded.columns,
  );
  await insertMissingCharacterRelations(trx, characterId, encoded.relations);
  if (currentCharacter.kind === "group") {
    await insertGroupMembersIfAbsent(trx, characterId, groups);
  }

  await trx
    .deleteFrom("character.attributes")
    .where("character_id", "=", characterId)
    .where("key", "in", keys)
    .execute();
}

/**
 * Migrates legacy non-attribute fallback rows stored in `chat.attributes` into
 * their canonical `chat.chats` columns and `chat.*` relation tables, stripping
 * NUL characters from legacy values and removing migrated fallback rows.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션입니다.
 * @returns Number of migrated chat fallback attribute rows. 이관된 채팅 폴백 속성 행 수입니다.
 */
async function migrateChatAttributesInTrx(
  trx: Transaction<PostgresDatabase>,
): Promise<number> {
  if (NON_ATTRIBUTE_CHAT_KEYS.length === 0) return 0;

  const rows = await trx
    .selectFrom("chat.attributes")
    .select(["chat_id", "key", "value"])
    .where("key", "in", NON_ATTRIBUTE_CHAT_KEYS)
    .execute();

  if (rows.length === 0) return 0;

  const byChat = groupFallbackRows(rows, (row) => row.chat_id);
  for (const [chatId, attrRows] of byChat) {
    await migrateChatFallbackGroup(trx, chatId, attrRows);
  }

  return rows.length;
}

/**
 * Migrates legacy non-attribute fallback rows stored in `character.attributes`
 * into their canonical `character.characters` columns and `character.*` relation
 * tables, stripping NUL characters and removing migrated fallback rows.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션입니다.
 * @returns Number of migrated character fallback attribute rows. 이관된 캐릭터 폴백 속성 행 수입니다.
 */
async function migrateCharacterAttributesInTrx(
  trx: Transaction<PostgresDatabase>,
): Promise<number> {
  const rows = await trx
    .selectFrom("character.attributes")
    .select(["character_id", "key", "value"])
    .where("key", "in", NON_ATTRIBUTE_CHARACTER_KEYS)
    .execute();

  if (rows.length === 0) return 0;

  const byCharacter = groupFallbackRows(rows, (row) => row.character_id);
  for (const [characterId, attrRows] of byCharacter) {
    await migrateCharacterFallbackGroup(trx, characterId, attrRows);
  }

  return rows.length;
}

/**
 * Runs all idempotent PostgreSQL schema constraint updates and legacy
 * `attributes` fallback data migrations during `PostgresStorage.init()`.
 * `PostgresStorage.init()` 과정에서 모든 멱등 PostgreSQL 스키마 제약 갱신과
 * 레거시 `attributes` 폴백 데이터 마이그레이션을 실행합니다.
 *
 * @param db - Kysely PostgreSQL database instance. Kysely PostgreSQL 데이터베이스 인스턴스입니다.
 */
export async function runAttributesFallbackMigration(
  db: Kysely<PostgresDatabase>,
): Promise<{ chatRows: number; characterRows: number }> {
  await migrateScriptStateNullConstraint(db);

  const result = await db.transaction().execute(async (trx) => {
    const chatRows = await migrateChatAttributesInTrx(trx);
    const characterRows = await migrateCharacterAttributesInTrx(trx);
    return { chatRows, characterRows };
  });

  if (result.chatRows > 0 || result.characterRows > 0) {
    migrationLog.info("migrated legacy attributes fallback rows", result);
  }

  return result;
}