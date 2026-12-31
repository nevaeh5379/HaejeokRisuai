import { sql, type Kysely, type Selectable, type Transaction, type Updateable } from "kysely";
import { z } from "zod";
import type { CharacterUpdate } from "../../../shared/protocol/domain/character.ts";
import type { CharacterFields } from "../../../shared/protocol/domain/character.ts";
import type { ChatFields, ChatUpdate } from "../../../shared/protocol/domain/chat.ts";
import type { CharactersTable } from "../../../shared/protocol/tables/character.ts";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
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

/** Keyed lookup over the chat field storage schema constant. 채팅 필드 저장소 스키마 상수의 키 조회 맵. */
const CHAT_STORAGE_BY_KEY = new Map<string, ChatFieldStorage>(
  Object.entries(CHAT_FIELD_STORAGE),
);

/** Identity columns never projected from fallback attribute rows. 폴백 속성 행에서 투영하지 않는 식별자 컬럼. */
const CHAT_FALLBACK_SKIP_KEYS = new Set(["id", "characterId", "position"]);

/** Group array attributes collected for `character.group_members`. `character.group_members`로 수집하는 그룹 배열 속성. */
const GROUP_ARRAY_KEYS = new Set([
  "characters",
  "characterTalks",
  "characterActive",
]);

/** Concrete value stored in a legacy fallback attribute row. 레거시 폴백 속성 행에 저장되는 구체 값. */
type FallbackAttrValue =
  | NonNullable<ChatFields[keyof ChatFields]>
  | NonNullable<CharacterFields[keyof CharacterFields]>;

/** One legacy fallback attribute row read from `*.attributes`. `*.attributes`에서 읽은 레거시 폴백 속성 행. */
type FallbackAttrRow = { key: string; value: FallbackAttrValue };

const groupCharactersSchema = z.array(z.string());
const groupTalksSchema = z.array(z.number());
const groupActiveSchema = z.array(z.boolean());

/** Normalized `chat.script_state` scalar map. 정규화된 `chat.script_state` 스칼라 맵. */
type ScriptStateMap = Record<string, string | number | boolean | null>;

/** Group array payload collected while reading character fallback rows. 캐릭터 폴백 행 읽기 중 수집한 그룹 배열 페이로드. */
type CharacterFallbackGroups = {
  characters?: string[];
  talks?: number[];
  active?: boolean[];
};

function setProperty<T extends object>(
  target: T,
  key: string,
  value: unknown,
): T {
  return { ...target, [key]: value };
}

/**
 * Recursively strips NUL (`\0`) characters from strings, arrays, and plain object
 * keys and values for migration into PostgreSQL columns and relation tables.
 * PostgreSQL 컬럼과 관계 테이블 이관을 위해 문자열·배열·일반 객체의 키와 값에서 NUL(`\0`) 문자를 재귀적으로 제거한다.
 *
 * @param value - Decoded legacy attribute value. 디코딩된 레거시 속성 값.
 * @returns Sanitized value free of NUL characters. NUL 문자가 제거된 값.
 */
export function stripNul(value: unknown): unknown {
  return stripNulValue(value);
}

function stripNulValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replaceAll("\0", "");
  }
  if (Array.isArray(value)) {
    return Array.from(value, (item: unknown): unknown => stripNulValue(item));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key.replaceAll("\0", ""),
        stripNulValue(item),
      ] as const),
    );
  }
  return value;
}

/** Decodes one legacy attribute value and strips NUL characters. 레거시 속성 값 하나를 디코딩하고 NUL 문자를 제거한다. */
function decodeFallbackAttr(value: unknown): unknown {
  return stripNul(decodeJsonValue(value));
}

/**
 * Serializes an unsupported legacy `scriptstate` entry so its data is preserved.
 * 레거시 `scriptstate`의 비지원 항목을 데이터 보존을 위해 직렬화한다.
 */
function stringifyLegacyValue(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Normalizes a legacy `scriptstate` object so every entry is a `chat.script_state`
 * scalar (`string | number | boolean | null`). Omits `undefined` entries and
 * stringifies unsupported values to prevent data loss.
 * 레거시 `scriptstate` 객체를 `chat.script_state` 스칼라 타입으로 정규화한다.
 * `undefined` 항목은 생략하고 비정형 값은 데이터 유실 방지를 위해 문자열로 변환한다.
 *
 * @param raw - Sanitized legacy scriptstate value. NUL이 제거된 레거시 scriptstate 값.
 * @returns Normalized scriptstate record, or `null` if input is not an object. 정규화된 객체, 입력이 객체가 아니면 `null`.
 */
function normalizeLegacyScriptStateValue(
  value: unknown,
): string | number | boolean | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (
    typeof value === "string" ||
    typeof value === "boolean" ||
    value === null
  ) {
    return value;
  }
  return stringifyLegacyValue(value);
}

/**
 * Normalizes one legacy scriptstate value to its stored scalar form.
 * 레거시 scriptstate 값 하나를 저장 스칼라 형태로 정규화한다.
 */
function normalizeLegacyScriptState(
  raw: unknown,
): ScriptStateMap | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const normalized: ScriptStateMap = {};
  for (const [key, value] of Object.entries(raw)) {
    normalized[key] = normalizeLegacyScriptStateValue(value);
  }
  return normalized;
}

/**
 * Ensures `chat.script_state` and `cold.chat_script_state` CHECK constraints
 * allow `value_type = 'null'` on pre-existing databases.
 * 기존 데이터베이스의 `chat.script_state`와 `cold.chat_script_state` CHECK 제약 조건이
 * `value_type = 'null'`을 허용하도록 갱신한다.
 *
 * @param db - Kysely PostgreSQL database instance. Kysely PostgreSQL 데이터베이스 인스턴스.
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

/** Groups fallback rows by owner ID, preserving first-seen order. 폴백 행을 처음 본 순서대로 소유자 ID별로 묶는다. */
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

/** Returns `true` when a fallback chat key maps to columns or relations. 폴백 채팅 키가 컬럼이나 관계에 매핑되면 `true`를 반환한다. */
function isProjectedChatKey(key: string): boolean {
  const storage = CHAT_STORAGE_BY_KEY.get(key);
  if (!storage) return false;
  if (storage.kind === "attribute" || storage.kind === "branch") return false;
  return !CHAT_FALLBACK_SKIP_KEYS.has(key);
}

/** Builds the `chatPatch` input from legacy chat fallback attribute rows. 레거시 채팅 폴백 속성 행으로 `chatPatch` 입력을 만든다. */
function buildChatFallbackPatch(attrRows: readonly FallbackAttrRow[]): ChatUpdate {
  let patch: ChatUpdate = {};
  for (const attr of attrRows) {
    if (!isProjectedChatKey(attr.key)) continue;

    const decoded = decodeFallbackAttr(attr.value);
    if (decoded === undefined) continue;

    if (attr.key === "scriptstate") {
      const normalized = normalizeLegacyScriptState(decoded);
      if (normalized) patch.scriptstate = normalized;
    } else {
      patch = setProperty(patch, attr.key, decoded);
    }
  }
  return patch;
}

/** Collects one group array attribute into the group payload. 그룹 배열 속성 하나를 그룹 페이로드에 모은다. */
function collectGroupArray(
  groups: CharacterFallbackGroups,
  key: string,
  decoded: unknown,
): void {
  if (key === "characters") {
    groups.characters = groupCharactersSchema.parse(decoded);
  } else if (key === "characterTalks") {
    groups.talks = groupTalksSchema.parse(decoded);
  } else {
    groups.active = groupActiveSchema.parse(decoded);
  }
}

/** Builds the `characterPatch` input and group arrays from fallback rows. 폴백 행으로 `characterPatch` 입력과 그룹 배열을 만든다. */
function buildCharacterFallbackPatch(attrRows: readonly FallbackAttrRow[]): {
  patch: CharacterUpdate;
  groups: CharacterFallbackGroups;
} {
  let patch: CharacterUpdate = {};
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
      patch = setProperty(patch, attr.key, decoded);
    }
  }
  return { patch, groups };
}

/** Returns `true` when an empty column slot accepts a non-empty string. 빈 컬럼 슬롯에 비어 있지 않은 문자열을 채울 수 있으면 `true`를 반환한다. */
function acceptsStringFill<T>(existing: T, incoming: T): boolean {
  return (
    (existing === "" || existing == null) &&
    typeof incoming === "string" &&
    incoming.length > 0
  );
}

/**
 * Fills canonical columns only when empty/null so newer writes are never overwritten.
 * 최신 쓰기를 덮어쓰지 않도록 현재 값이 비어 있거나 null인 컬럼만 채운다.
 */
async function updateChatColumns(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  currentChat: Selectable<ChatsTable>,
  columns: Updateable<ChatsTable>,
): Promise<void> {
  let columnUpdate: Updateable<ChatsTable> = {};
  for (const column of typedKeys(columns)) {
    const incoming = columns[column];
    const existing = currentChat[column];
    if (NON_NULLABLE_CHAT_COLUMNS.has(column)) {
      if (acceptsStringFill(existing, incoming)) {
        columnUpdate = { ...columnUpdate, [column]: incoming };
      }
    } else if (existing == null && incoming != null) {
      columnUpdate = { ...columnUpdate, [column]: incoming };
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

/** Character counterpart of {@link updateChatColumns}. {@link updateChatColumns}의 캐릭터 버전. */
async function updateCharacterColumns(
  trx: Transaction<PostgresDatabase>,
  characterId: string,
  currentCharacter: Selectable<CharactersTable>,
  columns: Updateable<CharactersTable>,
): Promise<void> {
  let columnUpdate: Updateable<CharactersTable> = {};
  for (const column of typedKeys(columns)) {
    const incoming = columns[column];
    const existing = currentCharacter[column];
    if (NON_NULLABLE_CHARACTER_COLUMNS.has(column)) {
      if (acceptsStringFill(existing, incoming)) {
        columnUpdate = { ...columnUpdate, [column]: incoming };
      }
    } else if (existing == null && incoming != null) {
      columnUpdate = { ...columnUpdate, [column]: incoming };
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

/** One `chat.memory` row batch produced by hypa relation mappers. hypa 관계 매퍼가 생성한 `chat.memory` 행 배치. */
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

/** Inserts missing `chat.*` relation batches produced by the patch. 패치가 생성한 누락된 `chat.*` 관계 배치를 삽입한다. */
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

/** Shifts asset positions past rows already stored for a character. 이미 저장된 캐릭터 에셋 행 뒤로 위치를 민다. */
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

/** Inserts missing `character.*` relation batches produced by the patch. 패치가 생성한 누락된 `character.*` 관계 배치를 삽입한다. */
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

/** Inserts group members once per group character when none exist. 멤버가 없는 그룹 캐릭터에 대해 멤버를 한 번 삽입한다. */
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
 * Migrates legacy non-attribute fallback rows from `chat.attributes` into
 * `chat.chats` columns and `chat.*` relation tables, stripping NUL characters
 * and deleting migrated rows.
 * `chat.attributes`의 레거시 비-속성 폴백 행을 `chat.chats` 컬럼과 `chat.*` 관계 테이블로
 * 이관하고, NUL 문자를 제거한 뒤 이관된 행을 삭제한다.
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
  await updateChatColumns(trx, chatId, currentChat, encoded.columns);
  await insertMissingChatRelations(trx, chatId, encoded.relations);

  await trx
    .deleteFrom("chat.attributes")
    .where("chat_id", "=", chatId)
    .where("key", "in", keys)
    .execute();
}

/**
 * Migrates legacy non-attribute fallback rows from `character.attributes` into
 * `character.characters` columns and `character.*` relation tables, stripping
 * NUL characters and deleting migrated rows.
 * `character.attributes`의 레거시 비-속성 폴백 행을 `character.characters` 컬럼과
 * `character.*` 관계 테이블로 이관하고, NUL 문자를 제거한 뒤 이관된 행을 삭제한다.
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
    currentCharacter,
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
 * Migrates legacy non-attribute fallback rows from `chat.attributes` within a transaction.
 * 트랜잭션 안에서 `chat.attributes`의 레거시 비-속성 폴백 행을 이관한다.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션.
 * @returns Number of migrated rows. 이관된 행 수.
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
 * Migrates legacy non-attribute fallback rows from `character.attributes` within a transaction.
 * 트랜잭션 안에서 `character.attributes`의 레거시 비-속성 폴백 행을 이관한다.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션.
 * @returns Number of migrated rows. 이관된 행 수.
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
 * Runs idempotent schema constraint updates and legacy `attributes` fallback
 * data migrations during `PostgresStorage.init()`.
 * `PostgresStorage.init()` 중 멱등 스키마 제약 갱신과 레거시 `attributes` 폴백 마이그레이션을 실행한다.
 *
 * @param db - Kysely PostgreSQL database instance. Kysely PostgreSQL 데이터베이스 인스턴스.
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