import { sql, type Insertable, type Transaction } from "kysely";
import { z } from "zod";
import { sqliteV1MessageGenerationInfoSchema } from "./legacyV1RecordSchemas.ts";
import type { SqlRow } from "../../common/sqlDialect.ts";
import { withProperty } from "../../common/fieldProjection.ts";
import { canUseText, encodeJsonValue } from "../../postgres/jsonCodec.ts";
import type {
  splitCharacter,
  splitChat,
  splitMessage,
} from "../codecs/relationalCodec.ts";
import { nullableNumber } from "../../common/codecs/relationalCodecCore.ts";
import { splitSetting } from "../codecs/settingsCodec.ts";
import { safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";

export const MESSAGE_STREAM_BATCH = 25;
export const GENERIC_STREAM_BATCH = 200;
export const PRESET_STREAM_BATCH = 10;
export const CUSTOM_STORAGE_KEY_BATCH = 100;
export const MESSAGE_BUFFER_FLUSH_BYTES = 128 * 1024;

/**
 * Progress snapshot emitted during in-place SQLite schema migration.
 * 제자리 SQLite 스키마 마이그레이션 중 전달되는 진행 상태 스냅샷.
 */
export interface SqliteMigrationProgress {
  readonly stage:
    | "preparing"
    | "settings"
    | "presets"
    | "modules"
    | "plugins"
    | "auxiliary"
    | "characters"
    | "chats"
    | "messages"
    | "branches"
    | "cold-archives"
    | "finalizing";
  readonly message: string;
  readonly current?: number;
  readonly total?: number;
}

/**
 * Optional callback receiving live SQLite schema migration progress updates.
 * 실시간 SQLite 스키마 마이그레이션 진행 상태 업데이트를 받는 선택적 콜백.
 */
export type SqliteMigrationProgressCallback = (
  progress: SqliteMigrationProgress,
) => void;

/**
 * Clamps a legacy ordering position to a non-negative integer matching
 * `CHECK (position >= 0)`.
 * 레거시 정렬 위치를 `CHECK (position >= 0)` 제약에 맞는 0 이상의 정수로 보정한다.
 *
 * @param position - Legacy numeric position value. 레거시 숫자 위치 값.
 * @returns Non-negative integer position. 0 이상의 정수 위치.
 */
export function normalizeLegacyPosition(position: number): number {
  if (!Number.isFinite(position)) return 0;
  return Math.max(0, Math.trunc(position));
}

export const tableNameRowSchema = z.strictObject({ name: z.string() });
export const legacyMetaRowSchema = z.strictObject({
  revision: z.number(),
  initialized: z.union([z.number(), z.boolean()]),
});
export const authorNoteRowSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  content_hash: z.string(),
  updated_at: z.number(),
});
export const authorNoteSettingsRowSchema = z.strictObject({
  allow_script_write: z.union([z.number(), z.boolean()]),
  updated_at: z.number(),
});
export const idRowSchema = z.strictObject({ id: z.string() });
export const characterTagRowSchema = z.strictObject({ tag: z.string() });
export const branchRowSchema = z.strictObject({
  chat_id: z.string(),
  id: z.string(),
  parent_branch_id: z.string().nullable(),
  fork_message_id: z.string().nullable(),
  head_message_id: z.string().nullable(),
  reason: z.enum(["root", "manual", "reroll"]),
  created_at: z.number(),
});
export const activeBranchRowSchema = z.strictObject({
  chat_id: z.string(),
  branch_id: z.string(),
});
export const branchLinkRowSchema = z.strictObject({
  chat_id: z.string(),
  message_id: z.string(),
  parent_message_id: z.string().nullable(),
  origin_branch_id: z.string(),
});
export const countRowSchema = z.strictObject({
  count: z.union([z.number(), z.string()]),
});
/**
 * Parses a nullable legacy SQLite `INTEGER` column that may hold numeric text.
 * 숫자 문자열이 들어 있을 수 있는 레거시 SQLite nullable `INTEGER` 컬럼을 파싱한다.
 */
export const sqliteNullableIntSchema = z
  .union([z.number(), z.string()])
  .nullable()
  .transform((value): number | null => nullableNumber(value));
/**
 * Parses a nullable legacy SQLite timestamp `INTEGER` column (number, numeric
 * string, or ISO date string).
 * 레거시 SQLite nullable 타임스탬프 `INTEGER` 컬럼(숫자, 숫자 문자열, ISO 날짜)을 파싱한다.
 */
export const sqliteNullableTimestampSchema = z
  .union([z.number(), z.string()])
  .nullable()
  .transform((value): number | null => {
    const numeric = nullableNumber(value);
    if (numeric !== null || typeof value !== "string") return numeric;
    const parsedDate = Date.parse(value.trim());
    return Number.isFinite(parsedDate) ? parsedDate : null;
  });

export type BranchRow = z.infer<typeof branchRowSchema>;

export const PLUGIN_CORE_KEYS = new Set([
  "id",
  "position",
  "name",
  "displayName",
  "script",
  "version",
  "versionOfPlugin",
  "updateURL",
  "enabled",
]);

/**
 * Buffers holding split relational rows for one streamed batch of messages.
 * 스트리밍된 메시지 배치 하나의 분리된 관계형 행 버퍼.
 */
export interface MessageBatchBuffers {
  coreRows: Array<Insertable<SqliteDatabase["chat.messages"]>>;
  attrRows: Array<Insertable<SqliteDatabase["chat.message_attributes"]>>;
  genRows: Array<Insertable<SqliteDatabase["chat.message_generation"]>>;
  promptInfoRows: Array<Insertable<SqliteDatabase["chat.message_prompt_info"]>>;
  promptToggleRows: Array<
    Insertable<SqliteDatabase["chat.message_prompt_toggles"]>
  >;
  promptItemRows: Array<Insertable<SqliteDatabase["chat.message_prompt_items"]>>;
  estimatedBytes: number;
}

/**
 * Optional generation metadata columns mapped into `generationInfo`.
 * `generationInfo`로 매핑할 선택적 생성 메타데이터 컬럼.
 */
export interface GenerationInfoOverrides {
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

const MAX_INSERT_CHUNK_BYTES = 128 * 1024;

/**
 * Estimates serialized byte size of one row object without allocating JSON strings.
 * JSON 문자열을 할당하지 않고 단일 행 객체의 직렬화 바이트 크기를 추정한다.
 *
 * @param row - Row object to measure. 크기를 추정할 행 객체.
 * @returns Approximate byte size. 대략적인 바이트 크기.
 */
function estimateInsertRowBytes(row: object): number {
  let bytes = 32;
  for (const value of Object.values(row)) {
    if (typeof value === "string") {
      bytes += value.length * 2;
    } else if (value instanceof Uint8Array) {
      bytes += value.byteLength * 2;
    } else {
      bytes += 16;
    }
  }
  return bytes;
}

/**
 * Inserts rows into a Kysely table in chunks honoring both SQLite's bind-variable
 * limit and a bounded payload byte budget so large rows are never combined into
 * one oversized multi-row `INSERT`.
 * SQLite 바인드 변수 제한과 페이로드 바이트 상한을 모두 지키는 청크 단위로 Kysely
 * 테이블에 행을 삽입하여 대형 행이 하나의 초대형 다중 `INSERT`로 묶이지 않도록 한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param table - Qualified target table name. 정규화된 대상 테이블 이름.
 * @param rows - Rows to insert. 삽입할 행 목록.
 */
export async function insertChunked<TB extends keyof SqliteDatabase & string>(
  trx: Transaction<SqliteDatabase>,
  table: TB,
  rows: readonly Insertable<SqliteDatabase[TB]>[],
): Promise<void> {
  if (rows.length === 0) return;
  const columnCount = Math.max(1, Object.keys(rows.at(0) ?? {}).length);
  const maxRows = safeInsertBatchRows("sqlite", columnCount);

  let batch: Insertable<SqliteDatabase[TB]>[] = [];
  let batchBytes = 0;

  for (const row of rows) {
    const rowBytes = estimateInsertRowBytes(row);
    const exceedsCount = batch.length >= maxRows;
    const exceedsBytes =
      batch.length > 0 && batchBytes + rowBytes > MAX_INSERT_CHUNK_BYTES;
    if (exceedsCount || exceedsBytes) {
      await trx.insertInto(table).values(batch).execute();
      batch = [];
      batchBytes = 0;
    }
    batch.push(row);
    batchBytes += rowBytes;
  }

  if (batch.length > 0) {
    await trx.insertInto(table).values(batch).execute();
  }
}

/**
 * Lists all existing SQLite table names inside the active transaction.
 * 활성 트랜잭션에서 존재하는 모든 SQLite 테이블 이름을 조회한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @returns Set of physical table names. 물리 테이블 이름 집합.
 */
export async function loadExistingTables(
  trx: Transaction<SqliteDatabase>,
): Promise<Set<string>> {
  const result = await sql`
    SELECT name FROM sqlite_master WHERE type = 'table'
  `.execute(trx);
  return new Set(result.rows.map((row) => tableNameRowSchema.parse(row).name));
}

/**
 * Safely parses JSON text, returning `null` if invalid.
 * JSON 텍스트를 안전하게 파싱하고 유효하지 않으면 `null`을 반환한다.
 *
 * @param raw - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed value or `null`. 파싱된 값 또는 `null`.
 */
export function parseJsonText(raw: string): unknown {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads an own property from an opaque SQL row or decoded document without
 * assuming a statically known key set.
 * 정적으로 알려진 키 집합을 가정하지 않고 불투명한 SQL 행 또는 디코딩된 문서에서
 * 자체 속성 하나를 읽는다.
 *
 * @param row - Opaque row or document object. 불투명한 행 또는 문서 객체.
 * @param key - Property name to read. 읽을 속성 이름.
 * @returns The property value, or `undefined` when absent. 속성 값 또는 없으면 `undefined`.
 */
export function readSqlRowProperty(row: SqlRow, key: string): unknown {
  for (const [entryKey, value] of Object.entries(row)) {
    if (entryKey === key) return value;
  }
  return undefined;
}

/**
 * Encodes a stored JSON string with `encodeJsonValue` while tolerating malformed legacy text.
 * 손상된 레거시 텍스트를 허용하면서 저장된 JSON 문자열을 `encodeJsonValue`로 재인코딩한다.
 *
 * @param raw - Raw JSON text. 원시 JSON 텍스트.
 * @returns Normalized JSON string safe for `relational-schema-v3`. `relational-schema-v3`에 안전한 정규화 JSON 문자열.
 */
export function normalizeJsonText(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    return JSON.stringify(encodeJsonValue(parsed));
  } catch {
    return raw;
  }
}

/**
 * Writes one setting into `system.settings` and, when non-scalar or non-UTF8-safe,
 * into `system.setting_values`.
 * 설정 하나를 `system.settings`에 기록하고, 비스칼라 또는 UTF-8 비안전 문자열은 `system.setting_values`에도 기록한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param key - Setting key. 설정 키.
 * @param value - Decoded setting value. 디코딩된 설정 값.
 */
export async function writeSettingRow(
  trx: Transaction<SqliteDatabase>,
  key: string,
  value: unknown,
): Promise<void> {
  if (value === undefined) return;
  const textVal = typeof value === "string" && canUseText(value) ? value : null;
  const numVal =
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const boolVal = typeof value === "boolean" ? value : null;
  const isScalar = textVal !== null || numVal !== null || boolVal !== null;

  await trx
    .insertInto("system.settings")
    .values({
      key,
      text_val: textVal,
      num_val: numVal,
      bool_val: boolVal,
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        text_val: textVal,
        num_val: numVal,
        bool_val: boolVal,
        updated_at: sqliteNow(),
      }),
    )
    .execute();

  if (isScalar) return;
  await insertChunked(
    trx,
    "system.setting_values",
    splitSetting(key, value).values,
  );
}

/**
 * Builds the `system.plugin_values` payload preserving default plugin extension
 * keys plus any extra fields from legacy plugin data.
 * 기본 플러그인 확장 키와 레거시 플러그인 데이터의 추가 필드를 보존하는 `system.plugin_values` 페이로드를 생성한다.
 *
 * @param decoded - Decoded plugin extension object. 디코딩된 플러그인 확장 객체.
 * @returns Plugin extension payload. 플러그인 확장 페이로드.
 */
export function buildPluginExtensionPayload(decoded: SqlRow): SqlRow {
  let ext: SqlRow = {
    arguments: readSqlRowProperty(decoded, "arguments") ?? {},
    realArg: readSqlRowProperty(decoded, "realArg") ?? {},
    customLink: readSqlRowProperty(decoded, "customLink") ?? [],
    argMeta: readSqlRowProperty(decoded, "argMeta") ?? {},
    allowedIPC: readSqlRowProperty(decoded, "allowedIPC") ?? [],
  };
  for (const key of Object.keys(decoded)) {
    if (PLUGIN_CORE_KEYS.has(key) || Object.hasOwn(ext, key)) continue;
    ext = withProperty(ext, key, readSqlRowProperty(decoded, key));
  }
  return ext;
}

/**
 * Converts a module payload into `system.module_values` insertable rows.
 * 모듈 페이로드를 `system.module_values` 삽입 행 배열로 변환한다.
 *
 * @param moduleId - Module identifier. 모듈 식별자.
 * @param payload - Module payload object. 모듈 페이로드 객체.
 * @returns Insertable module value rows. 삽입 가능한 모듈 값 행 배열.
 */
export function buildModuleValueRows(
  moduleId: string,
  payload: SqlRow,
): Array<Insertable<SqliteDatabase["system.module_values"]>> {
  return splitSetting(moduleId, payload).values.map((row) => ({
    module_id: moduleId,
    node_id: row.node_id,
    parent_node_id: row.parent_node_id,
    member_key: row.member_key,
    encoded_member_key: row.encoded_member_key,
    position: row.position,
    value_type: row.value_type,
    text_value: row.text_value,
    encoded_text_value: row.encoded_text_value,
    number_value: row.number_value,
    boolean_value: row.boolean_value,
  }));
}

/**
 * Converts a decoded plugin extension object into `system.plugin_values` insertable rows.
 * 디코딩된 플러그인 확장 객체를 `system.plugin_values` 삽입 행 배열로 변환한다.
 *
 * @param pluginId - Plugin identifier. 플러그인 식별자.
 * @param decoded - Decoded plugin extension object. 디코딩된 플러그인 확장 객체.
 * @returns Insertable plugin value rows. 삽입 가능한 플러그인 값 행 배열.
 */
export function buildPluginValueRows(
  pluginId: string,
  decoded: SqlRow,
): Array<Insertable<SqliteDatabase["system.plugin_values"]>> {
  const ext = buildPluginExtensionPayload(decoded);
  return splitSetting(pluginId, ext).values.map((row) => ({
    plugin_id: pluginId,
    node_id: row.node_id,
    parent_node_id: row.parent_node_id,
    member_key: row.member_key,
    encoded_member_key: row.encoded_member_key,
    position: row.position,
    value_type: row.value_type,
    text_value: row.text_value,
    encoded_text_value: row.encoded_text_value,
    number_value: row.number_value,
    boolean_value: row.boolean_value,
  }));
}

/**
 * Migrates one page of legacy `global_author_notes` rows.
 * 레거시 `global_author_notes` 행 한 페이지를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param offset - Page row offset. 페이지 행 오프셋.
 * @returns Number of rows processed in this page. 이 페이지에서 처리된 행 수.
 */
async function migrateAuthorNotePage(
  trx: Transaction<SqliteDatabase>,
  offset: number,
): Promise<number> {
  const result = await sql`
    SELECT id, name, content, content_hash, updated_at
    FROM global_author_notes
    ORDER BY id ASC
    LIMIT ${GENERIC_STREAM_BATCH} OFFSET ${offset}
  `.execute(trx);
  for (const raw of result.rows) {
    const row = authorNoteRowSchema.parse(raw);
    const normalizedHash = row.content_hash.toLowerCase();
    await trx
      .insertInto("system.global_author_notes")
      .values({
        id: row.id,
        name: row.name,
        content: row.content,
        content_hash: normalizedHash,
        updated_at: row.updated_at,
      })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet({
          name: row.name,
          content: row.content,
          content_hash: normalizedHash,
          updated_at: row.updated_at,
        }),
      )
      .execute();
  }
  return result.rows.length;
}

/**
 * Migrates legacy `global_author_notes` in bounded chunks.
 * 레거시 `global_author_notes`를 제한된 청크 단위로 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateAuthorNotes(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("global_author_notes")) return;
  let offset = 0;
  let hasMore = true;
  while (hasMore) {
    const count = await migrateAuthorNotePage(trx, offset);
    offset += count;
    hasMore = count === GENERIC_STREAM_BATCH;
  }
}

/**
 * Migrates the singleton legacy `global_author_note_settings` row.
 * 레거시 `global_author_note_settings` 단일 행을 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateAuthorNoteSettings(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("global_author_note_settings")) return;
  const result = await sql`
    SELECT allow_script_write, updated_at
    FROM global_author_note_settings
    WHERE singleton = 1
  `.execute(trx);
  const firstRow = result.rows.at(0);
  if (!firstRow) return;
  const row = authorNoteSettingsRowSchema.parse(firstRow);
  await trx
    .insertInto("system.global_author_note_settings")
    .values({
      singleton: 1,
      allow_script_write: Boolean(row.allow_script_write),
      updated_at: row.updated_at,
    })
    .onConflict((oc) =>
      oc.column("singleton").doUpdateSet({
        allow_script_write: Boolean(row.allow_script_write),
        updated_at: row.updated_at,
      }),
    )
    .execute();
}

/**
 * Writes all rows produced by `splitCharacter` into `character.*` tables.
 * `splitCharacter`가 반환한 모든 행을 `character.*` 테이블에 기록한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param characterId - Character ID. 캐릭터 ID.
 * @param split - Split character rows. 분리된 캐릭터 행 묶음.
 */
export async function writeCharacterSplit(
  trx: Transaction<SqliteDatabase>,
  characterId: string,
  split: ReturnType<typeof splitCharacter>,
): Promise<void> {
  await trx
    .insertInto("character.characters")
    .values({ ...split.core, updated_at: sqliteNow() })
    .execute();

  if (split.attributes.length > 0) {
    await insertChunked(
      trx,
      "character.attributes",
      split.attributes.map((row) => ({
        character_id: characterId,
        key: row.key,
        value: JSON.stringify(encodeJsonValue(row.value)),
      })),
    );
  }
  await insertChunked(trx, "character.tags", split.tags);
  await insertChunked(trx, "character.greetings", split.greetings);
  await insertChunked(trx, "character.biases", split.biases);
  await insertChunked(trx, "character.emotions", split.emotions);
  await insertChunked(trx, "character.modules", split.modules);
  await insertChunked(trx, "character.group_members", split.groupMembers);
  await insertChunked(trx, "character.chat_folders", split.chatFolders);
  if (split.scripts.length > 0) {
    await insertChunked(
      trx,
      "character.scripts",
      split.scripts.map((row) => ({
        ...row,
        trigger_payload:
          row.trigger_payload === null
            ? null
            : JSON.stringify(row.trigger_payload),
      })),
    );
  }
  await insertChunked(trx, "character.sd_data", split.sdData);
  await insertChunked(trx, "character.assets", split.assets);
  if (split.lore.length > 0) {
    await insertChunked(
      trx,
      "character.lore_entries",
      split.lore.map((row) => ({
        ...row,
        cache_payload:
          row.cache_payload === null ? null : JSON.stringify(row.cache_payload),
      })),
    );
  }
}

/**
 * Writes all rows produced by `splitChat` into `chat.*` tables.
 * `splitChat`이 반환한 모든 행을 `chat.*` 테이블에 기록한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Chat ID. 채팅 ID.
 * @param split - Split chat rows. 분리된 채팅 행 묶음.
 */
export async function writeChatSplit(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  split: ReturnType<typeof splitChat>,
): Promise<void> {
  await trx
    .insertInto("chat.chats")
    .values({ ...split.core, updated_at: sqliteNow() })
    .execute();

  if (split.attributes.length > 0) {
    await insertChunked(
      trx,
      "chat.attributes",
      split.attributes.map((attr) => ({
        chat_id: chatId,
        key: attr.key,
        value: JSON.stringify(encodeJsonValue(attr.value)),
      })),
    );
  }
  await insertChunked(trx, "chat.suggestions", split.suggestions);
  await insertChunked(trx, "chat.modules", split.modules);
  await insertChunked(trx, "chat.script_state", split.scriptState);
  await insertChunked(trx, "chat.bookmarks", split.bookmarks);
  if (split.memory.length > 0) {
    await insertChunked(
      trx,
      "chat.memory",
      split.memory.map((mem) => ({
        ...mem,
        payload: JSON.stringify(mem.payload),
      })),
    );
  }
  if (split.lore.length > 0) {
    await insertChunked(
      trx,
      "chat.lore_entries",
      split.lore.map((lore) => ({
        ...lore,
        cache_payload:
          lore.cache_payload === null
            ? null
            : JSON.stringify(lore.cache_payload),
      })),
    );
  }
}

/**
 * Merges core generation metadata columns into `merged.generationInfo` when
 * at least one column is non-null.
 * 핵심 생성 메타데이터 컬럼 중 하나 이상이 null이 아닐 때 `merged.generationInfo`에 병합한다.
 *
 * @param merged - Target message JSON object. 대상 메시지 JSON 객체.
 * @param existing - Existing `generationInfo` value from extension or JSON payload. 확장 노드 또는 JSON 페이로드의 기존 `generationInfo` 값.
 * @param overrides - Core generation column values. 핵심 생성 컬럼 값.
 */
export function applyGenerationInfo(
  merged: SqlRow,
  existing: unknown,
  overrides: GenerationInfoOverrides,
): void {
  if (
    overrides.model === null &&
    overrides.inputTokens === null &&
    overrides.outputTokens === null
  ) {
    return;
  }
  const parsed = sqliteV1MessageGenerationInfoSchema.safeParse(existing);
  const generationInfo: SqlRow = { ...(parsed.success ? parsed.data : {}) };
  if (overrides.model !== null) generationInfo.model = overrides.model;
  if (overrides.inputTokens !== null) generationInfo.inputTokens = overrides.inputTokens;
  if (overrides.outputTokens !== null) generationInfo.outputTokens = overrides.outputTokens;
  merged.generationInfo = generationInfo;
}

/**
 * Creates empty buffers for one streamed message batch.
 * 스트리밍된 메시지 배치 하나를 위한 빈 버퍼를 생성한다.
 *
 * @returns Initialized message batch buffers. 초기화된 메시지 배치 버퍼.
 */
export function createMessageBatchBuffers(): MessageBatchBuffers {
  return {
    coreRows: [],
    attrRows: [],
    genRows: [],
    promptInfoRows: [],
    promptToggleRows: [],
    promptItemRows: [],
    estimatedBytes: 0,
  };
}

/**
 * Appends one `splitMessage` result into the batch buffers.
 * `splitMessage` 결과 하나를 배치 버퍼에 추가한다.
 *
 * @param buffers - Target message batch buffers. 대상 메시지 배치 버퍼.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param split - Split message rows. 분리된 메시지 행 묶음.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 */
export function pushSplitMessageRows(
  buffers: MessageBatchBuffers,
  chatId: string,
  split: ReturnType<typeof splitMessage>,
  nowIso: string,
): void {
  const coreRow = { ...split.core, updated_at: nowIso };
  buffers.coreRows.push(coreRow);
  buffers.estimatedBytes += estimateInsertRowBytes(coreRow);
  for (const attr of split.attributes) {
    const attrRow = {
      chat_id: chatId,
      message_id: split.core.id,
      key: attr.key,
      value: JSON.stringify(encodeJsonValue(attr.value)),
    };
    buffers.attrRows.push(attrRow);
    buffers.estimatedBytes += estimateInsertRowBytes(attrRow);
  }
  if (split.generation) {
    buffers.genRows.push(split.generation);
    buffers.estimatedBytes += estimateInsertRowBytes(split.generation);
  }
  if (!split.prompt) return;
  buffers.promptInfoRows.push(split.prompt.info);
  buffers.estimatedBytes += estimateInsertRowBytes(split.prompt.info);
  for (const toggle of split.prompt.toggles) {
    buffers.promptToggleRows.push(toggle);
    buffers.estimatedBytes += estimateInsertRowBytes(toggle);
  }
  for (const item of split.prompt.items) {
    const itemRow = {
      ...item,
      payload: JSON.stringify(item.payload),
    };
    buffers.promptItemRows.push(itemRow);
    buffers.estimatedBytes += estimateInsertRowBytes(itemRow);
  }
}

/**
 * Flushes all buffered message rows into their respective `chat.message*` tables
 * and resets the buffers for reuse.
 * 버퍼링된 모든 메시지 행을 각 `chat.message*` 테이블에 기록하고 재사용을 위해
 * 버퍼를 초기화한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param buffers - Populated message batch buffers. 채워진 메시지 배치 버퍼.
 */
export async function flushMessageBatchBuffers(
  trx: Transaction<SqliteDatabase>,
  buffers: MessageBatchBuffers,
): Promise<void> {
  await insertChunked(trx, "chat.messages", buffers.coreRows);
  await insertChunked(trx, "chat.message_attributes", buffers.attrRows);
  await insertChunked(trx, "chat.message_generation", buffers.genRows);
  await insertChunked(trx, "chat.message_prompt_info", buffers.promptInfoRows);
  await insertChunked(
    trx,
    "chat.message_prompt_toggles",
    buffers.promptToggleRows,
  );
  await insertChunked(trx, "chat.message_prompt_items", buffers.promptItemRows);
  buffers.coreRows.length = 0;
  buffers.attrRows.length = 0;
  buffers.genRows.length = 0;
  buffers.promptInfoRows.length = 0;
  buffers.promptToggleRows.length = 0;
  buffers.promptItemRows.length = 0;
  buffers.estimatedBytes = 0;
}

/**
 * Flushes message batch buffers early once their estimated byte size reaches
 * {@link MESSAGE_BUFFER_FLUSH_BYTES} so large messages or prompt payloads do not
 * accumulate in V8 heap.
 * 추정 바이트 크기가 {@link MESSAGE_BUFFER_FLUSH_BYTES}에 도달하면 대형 메시지나
 * 프롬프트 페이로드가 V8 힙에 누적되지 않도록 버퍼를 조기 플러시한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param buffers - Populated message batch buffers. 채워진 메시지 배치 버퍼.
 */
export async function flushMessageBatchBuffersIfLarge(
  trx: Transaction<SqliteDatabase>,
  buffers: MessageBatchBuffers,
): Promise<void> {
  if (buffers.estimatedBytes < MESSAGE_BUFFER_FLUSH_BYTES) return;
  await flushMessageBatchBuffers(trx, buffers);
}

/**
 * Checks whether a legacy table has at least one row.
 * 레거시 테이블에 행이 하나 이상 있는지 확인한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param tableName - Hardcoded legacy table name. 하드코딩된 레거시 테이블 이름.
 * @returns `true` if the table has one or more rows. 행이 하나 이상 있으면 `true`.
 */
export async function tableHasRows(
  trx: Transaction<SqliteDatabase>,
  tableName: string,
): Promise<boolean> {
  const result = await sql`
    SELECT COUNT(*) AS count FROM ${sql.raw(`"${tableName}"`)}
  `.execute(trx);
  const firstRow = result.rows.at(0);
  if (!firstRow) return false;
  return Number(countRowSchema.parse(firstRow).count) > 0;
}

/**
 * Loads all legacy `chat_branches` rows for a single chat in bounded chunks.
 * 단일 채팅의 모든 레거시 `chat_branches` 행을 제한된 청크로 조회한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Chat ID. 채팅 ID.
 * @returns Validated branch rows and their ID set. 검증된 브랜치 행 목록과 ID 집합.
 */
async function loadChatBranches(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
): Promise<{ branchRows: BranchRow[]; branchIds: Set<string> }> {
  const branchIds = new Set<string>();
  const branchRows: BranchRow[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const result = await sql`
      SELECT chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at
      FROM chat_branches
      WHERE chat_id = ${chatId}
      ORDER BY created_at ASC, id ASC
      LIMIT ${GENERIC_STREAM_BATCH} OFFSET ${offset}
    `.execute(trx);
    for (const raw of result.rows) {
      const row = branchRowSchema.parse(raw);
      branchIds.add(row.id);
      branchRows.push(row);
    }
    offset += result.rows.length;
    hasMore = result.rows.length === GENERIC_STREAM_BATCH;
  }
  return { branchRows, branchIds };
}

/**
 * Migrates `chat_active_branches` for one chat, keeping only valid branch IDs.
 * 유효한 브랜치 ID만 유지하며 단일 채팅의 `chat_active_branches`를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Chat ID. 채팅 ID.
 * @param branchIds - Migrated branch IDs for this chat. 이 채팅의 마이그레이션된 브랜치 ID 집합.
 */
async function migrateActiveBranches(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  branchIds: ReadonlySet<string>,
): Promise<void> {
  const activeResult = await sql`
    SELECT chat_id, branch_id
    FROM chat_active_branches
    WHERE chat_id = ${chatId}
  `.execute(trx);
  for (const raw of activeResult.rows) {
    const row = activeBranchRowSchema.parse(raw);
    if (!branchIds.has(row.branch_id)) continue;
    await trx
      .insertInto("chat.active_branches")
      .values({ chat_id: row.chat_id, branch_id: row.branch_id })
      .execute();
  }
}

/**
 * Migrates one page of `message_branch_links` for a chat.
 * 단일 채팅의 `message_branch_links` 한 페이지를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Chat ID. 채팅 ID.
 * @param refs - Migrated message and branch ID sets for this chat. 이 채팅의 마이그레이션된 메시지 및 브랜치 ID 집합.
 * @param offset - Page row offset. 페이지 행 오프셋.
 * @returns Number of source rows read in this page. 이 페이지에서 읽은 원본 행 수.
 */
async function migrateBranchLinkPage(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  refs: {
    readonly messageIds: ReadonlySet<string>;
    readonly branchIds: ReadonlySet<string>;
  },
  offset: number,
): Promise<number> {
  const linkResult = await sql`
    SELECT chat_id, message_id, parent_message_id, origin_branch_id
    FROM message_branch_links
    WHERE chat_id = ${chatId}
    ORDER BY message_id ASC
    LIMIT ${GENERIC_STREAM_BATCH} OFFSET ${offset}
  `.execute(trx);
  if (linkResult.rows.length === 0) return 0;
  const linkRows: Array<
    Insertable<SqliteDatabase["chat.message_branch_links"]>
  > = [];
  for (const raw of linkResult.rows) {
    const row = branchLinkRowSchema.parse(raw);
    if (
      !refs.messageIds.has(row.message_id) ||
      !refs.branchIds.has(row.origin_branch_id)
    ) {
      continue;
    }
    linkRows.push(row);
  }
  await insertChunked(trx, "chat.message_branch_links", linkRows);
  return linkResult.rows.length;
}

/**
 * Migrates `message_branch_links` for one chat in bounded chunks.
 * 단일 채팅의 `message_branch_links`를 제한된 청크 단위로 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Chat ID. 채팅 ID.
 * @param branchIds - Migrated branch IDs for this chat. 이 채팅의 마이그레이션된 브랜치 ID 집합.
 */
async function migrateBranchLinks(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  branchIds: ReadonlySet<string>,
): Promise<void> {
  const msgRows = await trx
    .selectFrom("chat.messages")
    .select("id")
    .where("chat_id", "=", chatId)
    .execute();
  const refs = {
    messageIds: new Set(msgRows.map((row) => row.id)),
    branchIds,
  };
  let offset = 0;
  let hasMore = true;
  while (hasMore) {
    const count = await migrateBranchLinkPage(trx, chatId, refs, offset);
    offset += count;
    hasMore = count === GENERIC_STREAM_BATCH;
  }
}

/**
 * Migrates legacy `chat_branches`, `chat_active_branches`, and
 * `message_branch_links` while validating foreign-key references per chat.
 * 채팅별 외래 키 참조를 검증하며 레거시 `chat_branches`, `chat_active_branches`,
 * `message_branch_links`를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @param migratedChatIds - Valid migrated chat IDs. 유효하게 마이그레이션된 채팅 ID 집합.
 */
export async function migrateBranches(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  migratedChatIds: ReadonlySet<string>,
): Promise<void> {
  if (
    !existingTables.has("chat_branches") ||
    !(await tableHasRows(trx, "chat_branches"))
  ) {
    return;
  }
  const hasActive =
    existingTables.has("chat_active_branches") &&
    (await tableHasRows(trx, "chat_active_branches"));
  const hasLinks =
    existingTables.has("message_branch_links") &&
    (await tableHasRows(trx, "message_branch_links"));

  for (const chatId of migratedChatIds) {
    const { branchRows, branchIds } = await loadChatBranches(trx, chatId);
    if (branchRows.length === 0) continue;
    const sanitizedBranches = branchRows.map((row) => ({
      ...row,
      parent_branch_id:
        row.parent_branch_id !== null && branchIds.has(row.parent_branch_id)
          ? row.parent_branch_id
          : null,
    }));
    await insertChunked(trx, "chat.branches", sanitizedBranches);
    if (hasActive) await migrateActiveBranches(trx, chatId, branchIds);
    if (hasLinks) await migrateBranchLinks(trx, chatId, branchIds);
  }
}

/**
 * Copies `revision` and `initialized` from a legacy metadata table into
 * `system.storage_meta`.
 * 레거시 메타데이터 테이블의 `revision`과 `initialized`를 `system.storage_meta`에 복사한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param metaTable - Hardcoded legacy metadata table name. 하드코딩된 레거시 메타데이터 테이블 이름.
 */
export async function copyLegacyMeta(
  trx: Transaction<SqliteDatabase>,
  metaTable: "system_storage_meta" | "storage_meta",
): Promise<void> {
  const result = await sql`
    SELECT revision, initialized FROM ${sql.raw(`"${metaTable}"`)} WHERE singleton = 1
  `.execute(trx);
  const firstRow = result.rows.at(0);
  const meta = firstRow
    ? legacyMetaRowSchema.parse(firstRow)
    : { revision: 0, initialized: false };

  await trx
    .insertInto("system.storage_meta")
    .values({
      singleton: true,
      schema_version: 4,
      schema_layout: "relational-schema-v3",
      revision: meta.revision,
      initialized: Boolean(meta.initialized),
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.column("singleton").doUpdateSet({
        schema_version: 4,
        schema_layout: "relational-schema-v3",
        revision: meta.revision,
        initialized: Boolean(meta.initialized),
        updated_at: sqliteNow(),
      }),
    )
    .execute();
}

/**
 * Quotes a SQLite identifier safely with double quotes.
 * SQLite 식별자를 이중 따옴표로 안전하게 감싼다.
 *
 * @param identifier - Raw SQLite identifier. 원시 SQLite 식별자.
 * @returns Escaped double-quoted identifier. 이스케이프된 이중 따옴표 식별자.
 */
function quoteSqliteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * Drops a list of SQLite tables in multi-pass FK-safe order inside an active
 * transaction.
 * 활성 트랜잭션 안에서 외래 키 제약을 만족하도록 다중 패스로 SQLite 테이블 목록을 삭제한다.
 *
 * @param trx - Active migration transaction. 활성 마이그레이션 트랜잭션.
 * @param initialTables - Table names ordered child-first where possible. 가능한 자식 우선으로 정렬된 테이블 이름 목록.
 */
async function dropTablesInFkSafeOrder(
  trx: Transaction<SqliteDatabase>,
  initialTables: readonly string[],
): Promise<void> {
  let remaining = [...initialTables];
  while (remaining.length > 0) {
    const deferred: string[] = [];
    let lastError: unknown = null;
    for (const name of remaining) {
      try {
        await sql`DROP TABLE IF EXISTS ${sql.raw(quoteSqliteIdentifier(name))}`.execute(trx);
      } catch (error) {
        deferred.push(name);
        lastError = error;
      }
    }
    if (deferred.length === remaining.length) {
      throw lastError instanceof Error
        ? lastError
        : new Error("Failed to reset partial relational-schema-v3 tables");
    }
    remaining = deferred;
  }
}

/**
 * Drops any preexisting double-underscore `relational-schema-v3` triggers,
 * views, and tables inside the active transaction so a previously interrupted
 * or partially initialized migration can recover cleanly from untouched legacy
 * tables.
 * 이전에 중단되거나 부분 초기화된 마이그레이션이 손상되지 않은 레거시 테이블로부터
 * 안전하게 복구될 수 있도록, 활성 트랜잭션 안에서 기존의 이중 밑줄
 * `relational-schema-v3` 트리거·뷰·테이블을 모두 삭제한다.
 *
 * @param trx - Active migration transaction. 활성 마이그레이션 트랜잭션.
 */
export async function resetPartialNewSchemaTables(
  trx: Transaction<SqliteDatabase>,
): Promise<void> {
  const triggerRows = await sql`
    SELECT name FROM sqlite_master
    WHERE type = 'trigger' AND tbl_name LIKE '%\\_\\_%' ESCAPE '\\'
  `.execute(trx);
  for (const raw of triggerRows.rows) {
    const name = tableNameRowSchema.parse(raw).name;
    await sql`DROP TRIGGER IF EXISTS ${sql.raw(quoteSqliteIdentifier(name))}`.execute(trx);
  }

  const viewRows = await sql`
    SELECT name FROM sqlite_master
    WHERE type = 'view' AND name LIKE '%\\_\\_%' ESCAPE '\\'
  `.execute(trx);
  for (const raw of viewRows.rows) {
    const name = tableNameRowSchema.parse(raw).name;
    await sql`DROP VIEW IF EXISTS ${sql.raw(quoteSqliteIdentifier(name))}`.execute(trx);
  }

  const tableRows = await sql`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name LIKE '%\\_\\_%' ESCAPE '\\'
  `.execute(trx);
  // Reverse sqlite_master creation order so child tables are dropped before
  // parent tables under PRAGMA foreign_keys = ON.
  // PRAGMA foreign_keys = ON 환경에서 부모 테이블보다 자식 테이블이 먼저 삭제되도록
  // sqlite_master 생성 순서를 역순으로 뒤집는다.
  const tablesToDrop = tableRows.rows
    .map((raw) => tableNameRowSchema.parse(raw).name)
    .reverse();
  await dropTablesInFkSafeOrder(trx, tablesToDrop);
}

/**
 * Drops legacy tables in child-first order without touching double-underscore
 * `relational-schema-v3` tables or triggers.
 * 이중 밑줄 `relational-schema-v3` 테이블·트리거를 건드리지 않고
 * 레거시 테이블을 자식부터 순서대로 삭제한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @param dropOrder - Hardcoded child-first table drop order. 하드코딩된 자식 우선 삭제 순서.
 */
export async function dropLegacyTables(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  dropOrder: readonly string[],
): Promise<void> {
  for (const tableName of dropOrder) {
    if (!existingTables.has(tableName)) continue;
    await sql`DROP TABLE IF EXISTS ${sql.raw(`"${tableName}"`)}`.execute(trx);
  }
}
