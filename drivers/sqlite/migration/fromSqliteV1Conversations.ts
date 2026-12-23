import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import {
  splitCharacter,
  splitChat,
  splitMessage,
} from "../codecs/relationalCodec.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import { asJsonObject } from "./extensionNodes.ts";
import {
  legacyNullableNumberSchema,
  legacyNullableStringSchema,
  legacyNullableTimestampSchema,
  legacyNumberSchema,
  legacyStringSchema,
} from "./legacyColumnSchemas.ts";
import {
  MESSAGE_STREAM_BATCH,
  applyGenerationInfo,
  characterTagRowSchema,
  createMessageBatchBuffers,
  flushMessageBatchBuffers,
  flushMessageBatchBuffersIfLarge,
  idRowSchema,
  normalizeLegacyPosition,
  parseJsonText,
  pushSplitMessageRows,
  writeCharacterSplit,
  writeChatSplit,
  type SqliteMigrationProgressCallback,
} from "./migrationHelpers.ts";

const characterRowSchema = z.object({
  id: z.string(),
  position: legacyNumberSchema,
  kind: legacyStringSchema,
  name: legacyStringSchema,
  image: legacyNullableStringSchema,
  last_interaction_time: legacyNullableTimestampSchema,
  trash_time: legacyNullableTimestampSchema,
  data_json: z.string(),
});
const chatRowSchema = z.object({
  id: z.string(),
  character_id: z.string(),
  position: legacyNumberSchema,
  name: legacyStringSchema,
  folder_id: legacyNullableStringSchema,
  last_message_time: legacyNullableTimestampSchema,
  data_json: z.string(),
});
const messageRowSchema = z.object({
  id: z.string(),
  position: legacyNumberSchema,
  role: legacyStringSchema,
  content_text: legacyNullableStringSchema,
  sent_time: legacyNullableTimestampSchema,
  sender_name: legacyNullableStringSchema,
  model: legacyNullableStringSchema,
  input_tokens: legacyNullableNumberSchema,
  output_tokens: legacyNullableNumberSchema,
  data_json: z.string(),
});

/**
 * Merges core `sqlite-relational-v1` character columns and tags into its parsed JSON.
 * `sqlite-relational-v1` 캐릭터 핵심 컬럼과 태그를 파싱된 JSON과 병합한다.
 *
 * @param row - Validated character row. 검증된 캐릭터 행.
 * @param tags - Ordered tag strings. 정렬된 태그 문자열 목록.
 * @returns Merged character JSON object. 병합된 캐릭터 JSON 객체.
 */
function buildCharacterDocument(
  row: z.infer<typeof characterRowSchema>,
  tags: string[],
): JsonObject {
  const parsed = asJsonObject(parseJsonText(row.data_json)) ?? {};
  const merged: JsonObject = {
    ...parsed,
    type: row.kind === "group" ? "group" : "character",
    name: row.name,
  };
  if (row.image !== null) merged.image = row.image;
  if (row.last_interaction_time !== null) {
    merged.lastInteraction = row.last_interaction_time;
  }
  if (row.trash_time !== null) merged.trashTime = row.trash_time;
  if (tags.length > 0 || !Array.isArray(parsed.tags)) merged.tags = tags;
  return merged;
}

/**
 * Migrates `characters` and `character_tags` from `sqlite-relational-v1` one
 * character at a time.
 * `sqlite-relational-v1`의 `characters`와 `character_tags`를 캐릭터 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @returns Set of migrated character IDs. 마이그레이션된 캐릭터 ID 집합.
 */
export async function migrateSqliteV1Characters(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<Set<string>> {
  const migratedIds = new Set<string>();
  if (!existingTables.has("characters")) return migratedIds;
  const hasTags = existingTables.has("character_tags");

  const idsResult = await sql`
    SELECT id FROM characters ORDER BY position ASC, id ASC
  `.execute(trx);
  const total = idsResult.rows.length;
  let processed = 0;

  for (const rawId of idsResult.rows) {
    processed += 1;
    onProgress?.({
      stage: "characters",
      message: `Migrating Database (Do not close): Characters (${processed}/${total})...`,
      current: processed,
      total,
    });
    const id = idRowSchema.parse(rawId).id;
    const rowResult = await sql`
      SELECT id, position, kind, name, image, last_interaction_time, trash_time, data_json
      FROM characters
      WHERE id = ${id}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const row = characterRowSchema.parse(firstRow);

    let tags: string[] = [];
    if (hasTags) {
      const tagResult = await sql`
        SELECT tag FROM character_tags WHERE character_id = ${id} ORDER BY position ASC
      `.execute(trx);
      tags = tagResult.rows.map((raw) => characterTagRowSchema.parse(raw).tag);
    }

    const split = splitCharacter({
      id: row.id,
      position: normalizeLegacyPosition(row.position),
      data: buildCharacterDocument(row, tags),
    });
    await writeCharacterSplit(trx, row.id, split);
    migratedIds.add(row.id);
  }
  return migratedIds;
}

/**
 * Migrates `chats` from `sqlite-relational-v1` one chat at a time.
 * `sqlite-relational-v1`의 `chats`를 채팅 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @param migratedCharacterIds - Valid migrated character IDs. 유효하게 마이그레이션된 캐릭터 ID 집합.
 * @returns Set of migrated chat IDs. 마이그레이션된 채팅 ID 집합.
 */
export async function migrateSqliteV1Chats(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  migratedCharacterIds: ReadonlySet<string>,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<Set<string>> {
  const migratedChatIds = new Set<string>();
  if (!existingTables.has("chats")) return migratedChatIds;

  const idsResult = await sql`
    SELECT id FROM chats ORDER BY character_id ASC, position ASC, id ASC
  `.execute(trx);
  const total = idsResult.rows.length;
  let processed = 0;

  for (const rawId of idsResult.rows) {
    processed += 1;
    onProgress?.({
      stage: "chats",
      message: `Migrating Database (Do not close): Chats (${processed}/${total})...`,
      current: processed,
      total,
    });
    const id = idRowSchema.parse(rawId).id;
    const rowResult = await sql`
      SELECT id, character_id, position, name, folder_id, last_message_time, data_json
      FROM chats
      WHERE id = ${id}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const row = chatRowSchema.parse(firstRow);
    if (!migratedCharacterIds.has(row.character_id)) continue;

    const parsed = asJsonObject(parseJsonText(row.data_json)) ?? {};
    const merged: JsonObject = { ...parsed, name: row.name };
    if (row.folder_id !== null) merged.folderId = row.folder_id;
    if (row.last_message_time !== null) merged.lastDate = row.last_message_time;

    const split = splitChat({
      id: row.id,
      characterId: row.character_id,
      position: normalizeLegacyPosition(row.position),
      data: merged,
    });
    await writeChatSplit(trx, row.id, split);
    migratedChatIds.add(row.id);
  }
  return migratedChatIds;
}

/**
 * Merges core `sqlite-relational-v1` message columns into its parsed `data_json`.
 * `sqlite-relational-v1` 메시지 핵심 컬럼을 파싱된 `data_json`과 병합한다.
 *
 * @param row - Validated message row. 검증된 메시지 행.
 * @returns Combined message object ready for `splitMessage`. `splitMessage`에 전달할 병합된 메시지 객체.
 */
function buildMessageDocument(row: z.infer<typeof messageRowSchema>): JsonObject {
  const parsed = asJsonObject(parseJsonText(row.data_json)) ?? {};
  const merged: JsonObject = {
    ...parsed,
    role: row.role === "char" ? "char" : "user",
    data:
      typeof parsed.data === "string" ? parsed.data : (row.content_text ?? ""),
  };
  if (row.sender_name !== null) merged.name = row.sender_name;
  if (row.sent_time !== null) merged.time = row.sent_time;
  applyGenerationInfo(merged, parsed.generationInfo, {
    model: row.model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
  });
  return merged;
}

interface MessageCursor {
  readonly position: number;
  readonly id: string;
}

/**
 * Streams and inserts one keyset page of `sqlite-relational-v1` messages for a chat.
 * 단일 채팅의 `sqlite-relational-v1` 메시지 키셋 페이지 하나를 스트리밍하여 삽입한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param cursor - Last migrated `(position, id)` cursor, or `null`. 마지막 마이그레이션된 커서 또는 `null`.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Processed message count and next keyset cursor. 처리된 메시지 수와 다음 키셋 커서.
 */
async function migrateMessagePage(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  cursor: MessageCursor | null,
  nowIso: string,
): Promise<{ readonly count: number; readonly lastCursor: MessageCursor | null }> {
  const msgResult =
    cursor === null
      ? await sql`
          SELECT id, position, role, content_text, sent_time, sender_name, model, input_tokens, output_tokens, data_json
          FROM messages
          WHERE chat_id = ${chatId}
          ORDER BY position ASC, id ASC
          LIMIT ${MESSAGE_STREAM_BATCH}
        `.execute(trx)
      : await sql`
          SELECT id, position, role, content_text, sent_time, sender_name, model, input_tokens, output_tokens, data_json
          FROM messages
          WHERE chat_id = ${chatId}
            AND (
              position > ${cursor.position}
              OR (position = ${cursor.position} AND id > ${cursor.id})
            )
          ORDER BY position ASC, id ASC
          LIMIT ${MESSAGE_STREAM_BATCH}
        `.execute(trx);
  if (msgResult.rows.length === 0) return { count: 0, lastCursor: cursor };

  let lastCursor: MessageCursor | null = cursor;
  const buffers = createMessageBatchBuffers();
  for (const raw of msgResult.rows) {
    const message = messageRowSchema.parse(raw);
    lastCursor = { position: message.position, id: message.id };
    const split = splitMessage({
      id: message.id,
      chatId,
      position: normalizeLegacyPosition(message.position),
      data: buildMessageDocument(message),
    });
    pushSplitMessageRows(buffers, chatId, split, nowIso);
    await flushMessageBatchBuffersIfLarge(trx, buffers);
  }
  await flushMessageBatchBuffers(trx, buffers);
  return { count: msgResult.rows.length, lastCursor };
}

/**
 * Streams `messages` from `sqlite-relational-v1` for every migrated chat in
 * bounded keyset pages of {@link MESSAGE_STREAM_BATCH} rows.
 * 마이그레이션된 모든 채팅의 `sqlite-relational-v1` `messages`를
 * {@link MESSAGE_STREAM_BATCH}행 키셋 페이지로 스트리밍 이관한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @param migratedChatIds - Valid migrated chat IDs. 유효하게 마이그레이션된 채팅 ID 집합.
 * @returns Chat IDs that received at least one message. 하나 이상의 메시지가 이관된 채팅 ID 목록.
 */
export async function migrateSqliteV1Messages(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  migratedChatIds: ReadonlySet<string>,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<string[]> {
  if (!existingTables.has("messages")) return [];
  const nowIso = new Date().toISOString();
  const affectedChatIds: string[] = [];
  const totalChats = migratedChatIds.size;
  let processedChats = 0;

  for (const chatId of migratedChatIds) {
    processedChats += 1;
    onProgress?.({
      stage: "messages",
      message: `Migrating Database (Do not close): Messages (chat ${processedChats}/${totalChats})...`,
      current: processedChats,
      total: totalChats,
    });
    let cursor: MessageCursor | null = null;
    let chatHasMessages = false;
    let hasMore = true;

    while (hasMore) {
      const page = await migrateMessagePage(trx, chatId, cursor, nowIso);
      if (page.count > 0) chatHasMessages = true;
      cursor = page.lastCursor;
      hasMore = page.count === MESSAGE_STREAM_BATCH;
    }

    if (chatHasMessages) affectedChatIds.push(chatId);
  }
  return affectedChatIds;
}
