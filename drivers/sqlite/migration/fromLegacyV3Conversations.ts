import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { SqlRow } from "../../common/sqlDialect.ts";
import {
  splitCharacter,
  splitChat,
  splitMessage,
} from "../codecs/relationalCodec.ts";
import {
  parseCharacterDocument,
  parseChatDocument,
  parseMessageDocument,
} from "./splitDocumentSchemas.ts";
import { decodeUtf16LeBase64 } from "../kysely/binaryEncoding.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import {
  EXTENSION_NODE_PAGE_SIZE,
  decodeExtensionObject,
  extensionNodeRowSchema,
  loadExtensionObjectStreamed,
  loadMessageExtensionObjectStreamed,
  type ExtensionNodeRow,
} from "./extensionNodes.ts";
import {
  MESSAGE_STREAM_BATCH,
  applyGenerationInfo,
  characterTagRowSchema,
  createMessageBatchBuffers,
  flushMessageBatchBuffers,
  flushMessageBatchBuffersIfLarge,
  readSqlRowProperty,
  idRowSchema,
  normalizeLegacyPosition,
  pushSplitMessageRows,
  sqliteNullableIntSchema,
  sqliteNullableTimestampSchema,
  writeCharacterSplit,
  writeChatSplit,
  type SqliteMigrationProgressCallback,
} from "./migrationHelpers.ts";

export const legacyCharacterBaseSchema = z.strictObject({
  id: z.string(),
  position: z.number(),
  kind: z.string(),
  name: z.string(),
  image: z.string().nullable(),
  trash_time: sqliteNullableTimestampSchema,
  last_interaction_time: sqliteNullableTimestampSchema,
});
const characterRowSchema = legacyCharacterBaseSchema.extend({
  creation_time: sqliteNullableTimestampSchema,
  modification_time: sqliteNullableTimestampSchema,
});
export const legacyChatBaseSchema = z.strictObject({
  id: z.string(),
  character_id: z.string(),
  position: z.number(),
  name: z.string(),
  folder_id: z.string().nullable(),
  last_message_time: sqliteNullableTimestampSchema,
});
const chatRowSchema = legacyChatBaseSchema.extend({
  note: z.string(),
});
export const legacyMessageBaseSchema = z.strictObject({
  id: z.string(),
  position: z.number(),
  role: z.string(),
  content_text: z.string().nullable(),
  sender_name: z.string().nullable(),
  sent_time: sqliteNullableTimestampSchema,
  input_tokens: sqliteNullableIntSchema,
  output_tokens: sqliteNullableIntSchema,
});
const messageRowSchema = legacyMessageBaseSchema.extend({
  content_encoded: z.string().nullable(),
  generation_model: z.string().nullable(),
});
const keyedExtensionNodeRowSchema = extensionNodeRowSchema.extend({
  message_id: z.string(),
});
const messageNodeCountRowSchema = z.strictObject({
  message_id: z.string(),
  node_count: z.union([z.number(), z.string()]),
});

type LegacyV3MessageRow = z.infer<typeof messageRowSchema>;

/**
 * Builds the authoritative core JSON fields for a legacy v3 character row.
 * 레거시 v3 캐릭터 행의 핵심 JSON 필드 객체를 생성한다.
 *
 * @param row - Validated character row. 검증된 캐릭터 행.
 * @param tags - Ordered tag strings. 정렬된 태그 문자열 목록.
 * @returns Core character field map. 핵심 캐릭터 필드 맵.
 */
function buildCharacterBase(
  row: z.infer<typeof characterRowSchema>,
  tags: string[],
): SqlRow {
  return {
    type: row.kind === "group" ? "group" : "character",
    name: row.name,
    tags,
    ...(row.image !== null ? { image: row.image } : {}),
    ...(row.trash_time !== null ? { trashTime: row.trash_time } : {}),
    ...(row.creation_time !== null ? { creation_date: row.creation_time } : {}),
    ...(row.modification_time !== null
      ? { modification_date: row.modification_time }
      : {}),
    ...(row.last_interaction_time !== null
      ? { lastInteraction: row.last_interaction_time }
      : {}),
  };
}

/**
 * Migrates legacy `characters`, `character_tags`, and `character_extension_nodes`
 * one character at a time.
 * 레거시 `characters`, `character_tags`, `character_extension_nodes`를 캐릭터 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @returns Set of migrated character IDs. 마이그레이션된 캐릭터 ID 집합.
 */
export async function migrateLegacyV3Characters(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<Set<string>> {
  const migratedIds = new Set<string>();
  if (!existingTables.has("characters")) return migratedIds;
  const hasTags = existingTables.has("character_tags");
  const hasNodes = existingTables.has("character_extension_nodes");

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
      SELECT id, position, kind, name, image, trash_time, creation_time, modification_time, last_interaction_time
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

    const base = buildCharacterBase(row, tags);
    const decoded = hasNodes
      ? await loadExtensionObjectStreamed(
          trx,
          "character_extension_nodes",
          id,
        )
      : null;
    const merged = decoded ? { ...decoded, ...base } : { ...base };
    const split = splitCharacter({
      id: row.id,
      position: normalizeLegacyPosition(row.position),
      data: parseCharacterDocument(
        merged,
        row.kind === "group" ? "group" : "character",
      ),
    });
    await writeCharacterSplit(trx, row.id, split);
    migratedIds.add(row.id);
  }
  return migratedIds;
}

/**
 * Migrates a single legacy v3 chat row and its extension nodes.
 * 단일 레거시 v3 채팅 행과 확장 노드를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param id - Chat ID. 채팅 ID.
 * @param migratedCharacterIds - Valid migrated character IDs. 유효하게 마이그레이션된 캐릭터 ID 집합.
 * @param hasNodes - Whether `chat_extension_nodes` exists. `chat_extension_nodes` 존재 여부.
 * @returns `true` if the chat was migrated. 채팅이 이관되었으면 `true`.
 */
async function migrateSingleLegacyV3Chat(
  trx: Transaction<SqliteDatabase>,
  id: string,
  migratedCharacterIds: ReadonlySet<string>,
  hasNodes: boolean,
): Promise<boolean> {
  const rowResult = await sql`
    SELECT id, character_id, position, name, note, folder_id, last_message_time
    FROM chats
    WHERE id = ${id}
  `.execute(trx);
  const firstRow = rowResult.rows.at(0);
  if (!firstRow) return false;
  const row = chatRowSchema.parse(firstRow);
  if (!migratedCharacterIds.has(row.character_id)) return false;

  const base = {
    name: row.name,
    note: row.note,
    ...(row.folder_id !== null ? { folderId: row.folder_id } : {}),
    ...(row.last_message_time !== null ? { lastDate: row.last_message_time } : {}),
  };

  const decoded = hasNodes
    ? await loadExtensionObjectStreamed(trx, "chat_extension_nodes", id)
    : null;
  const merged = decoded ? { ...decoded, ...base } : { ...base };
  const split = splitChat({
    id: row.id,
    characterId: row.character_id,
    position: normalizeLegacyPosition(row.position),
    data: parseChatDocument(merged),
  });
  await writeChatSplit(trx, row.id, split);
  return true;
}

/**
 * Migrates legacy `chats` and `chat_extension_nodes` one chat at a time.
 * 레거시 `chats`와 `chat_extension_nodes`를 채팅 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @param migratedCharacterIds - Valid migrated character IDs. 유효하게 마이그레이션된 캐릭터 ID 집합.
 * @returns Set of migrated chat IDs. 마이그레이션된 채팅 ID 집합.
 */
export async function migrateLegacyV3Chats(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  migratedCharacterIds: ReadonlySet<string>,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<Set<string>> {
  const migratedChatIds = new Set<string>();
  if (!existingTables.has("chats")) return migratedChatIds;
  const hasNodes = existingTables.has("chat_extension_nodes");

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
    const migrated = await migrateSingleLegacyV3Chat(
      trx,
      id,
      migratedCharacterIds,
      hasNodes,
    );
    if (migrated) migratedChatIds.add(id);
  }
  return migratedChatIds;
}

/**
 * Merges core legacy v3 message columns and `generationInfo` with an already
 * decoded `message_extension_nodes` object.
 * 레거시 v3 메시지 핵심 컬럼 및 `generationInfo`를 이미 디코딩된
 * `message_extension_nodes` 객체와 병합한다.
 *
 * @param row - Validated legacy message row. 검증된 레거시 메시지 행.
 * @param decoded - Decoded extension node object, or `null`. 디코딩된 확장 노드 객체 또는 `null`.
 * @returns Combined message object ready for `splitMessage`. `splitMessage`에 전달할 병합된 메시지 객체.
 */
function buildMessageDocument(
  row: LegacyV3MessageRow,
  decoded: SqlRow | null,
): SqlRow {
  const base = decoded ?? {};
  const content =
    row.content_encoded !== null
      ? decodeUtf16LeBase64(row.content_encoded)
      : (row.content_text ?? "");

  const merged: SqlRow = {
    ...base,
    role: row.role === "char" ? "char" : "user",
    data: content,
    ...(row.sender_name !== null ? { name: row.sender_name } : {}),
    ...(row.sent_time !== null ? { time: row.sent_time } : {}),
  };
  return applyGenerationInfo(
    merged,
    readSqlRowProperty(base, "generationInfo"),
    {
      model: row.generation_model,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
    },
  );
}

/**
 * Counts `message_extension_nodes` rows per message ID for one message page.
 * 단일 메시지 페이지의 메시지 ID별 `message_extension_nodes` 행 수를 조회한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param messages - Message rows in the current page. 현재 페이지의 메시지 행 목록.
 * @returns Map from message ID to extension node row count. 메시지 ID별 확장 노드 행 수 맵.
 */
async function countMessageExtensionNodes(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  messages: readonly LegacyV3MessageRow[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const placeholders = sql.join(
    messages.map((m) => sql`${m.id}`),
    sql`, `,
  );
  const countResult = await sql`
    SELECT message_id, COUNT(*) AS node_count
    FROM message_extension_nodes
    WHERE chat_id = ${chatId} AND message_id IN (${placeholders})
    GROUP BY message_id
  `.execute(trx);
  for (const raw of countResult.rows) {
    const parsed = messageNodeCountRowSchema.parse(raw);
    const count = Number(parsed.node_count);
    if (count > 0) counts.set(parsed.message_id, count);
  }
  return counts;
}

/**
 * Fetches and decodes extension nodes for a bounded batch of small messages
 * whose combined node count fits inside {@link EXTENSION_NODE_PAGE_SIZE}.
 * 합산 노드 수가 {@link EXTENSION_NODE_PAGE_SIZE} 이내인 소규모 메시지 배치의
 * 확장 노드를 조회·디코딩한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param messageIds - Small message IDs to load together. 함께 로드할 소규모 메시지 ID 목록.
 * @param target - Destination map receiving decoded extension objects. 디코딩된 확장 객체를 저장할 대상 맵.
 */
async function loadSmallMessageNodeBatch(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  messageIds: readonly string[],
  target: Map<string, SqlRow>,
): Promise<void> {
  if (messageIds.length === 0) return;
  const placeholders = sql.join(
    messageIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const nodeResult = await sql`
    SELECT message_id, node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
    FROM message_extension_nodes
    WHERE chat_id = ${chatId} AND message_id IN (${placeholders})
    ORDER BY message_id ASC, node_id ASC
  `.execute(trx);
  const grouped = new Map<string, ExtensionNodeRow[]>();
  for (const rawNode of nodeResult.rows) {
    const parsed = keyedExtensionNodeRowSchema.parse(rawNode);
    const { message_id: messageId, ...node } = parsed;
    const bucket = grouped.get(messageId);
    if (bucket) {
      bucket.push(node);
    } else {
      grouped.set(messageId, [node]);
    }
  }
  for (const [messageId, rows] of grouped.entries()) {
    const decoded = decodeExtensionObject(rows);
    if (decoded) target.set(messageId, decoded);
  }
}

/**
 * Decodes extension nodes for a page of messages in bounded batches, falling
 * back to per-message keyset streaming for messages with more than
 * {@link EXTENSION_NODE_PAGE_SIZE} nodes.
 * 제한된 배치로 메시지 페이지의 확장 노드를 디코딩하며,
 * {@link EXTENSION_NODE_PAGE_SIZE}를 초과하는 대형 메시지는 메시지별 키셋
 * 스트리밍으로 처리한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param messages - Message rows in the current page. 현재 페이지의 메시지 행 목록.
 * @returns Decoded extension objects keyed by message ID. 메시지 ID별 디코딩된 확장 객체 맵.
 */
async function decodeMessageExtensionObjects(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  messages: readonly LegacyV3MessageRow[],
): Promise<{
  readonly smallDecoded: Map<string, SqlRow>;
  readonly largeIds: Set<string>;
}> {
  const counts = await countMessageExtensionNodes(trx, chatId, messages);
  const smallDecoded = new Map<string, SqlRow>();
  const largeIds = new Set<string>();
  let batchIds: string[] = [];
  let batchNodes = 0;

  for (const message of messages) {
    const nodeCount = counts.get(message.id) ?? 0;
    if (nodeCount === 0) continue;
    if (nodeCount > EXTENSION_NODE_PAGE_SIZE) {
      largeIds.add(message.id);
      continue;
    }
    if (batchIds.length > 0 && batchNodes + nodeCount > EXTENSION_NODE_PAGE_SIZE) {
      await loadSmallMessageNodeBatch(trx, chatId, batchIds, smallDecoded);
      batchIds = [];
      batchNodes = 0;
    }
    batchIds.push(message.id);
    batchNodes += nodeCount;
  }
  await loadSmallMessageNodeBatch(trx, chatId, batchIds, smallDecoded);
  return { smallDecoded, largeIds };
}

interface MessageCursor {
  readonly position: number;
  readonly id: string;
}

/**
 * Streams and inserts one keyset page of legacy v3 messages for a chat.
 * 단일 채팅의 레거시 v3 메시지 키셋 페이지 하나를 스트리밍하여 삽입한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param options - Streaming options for this page. 이 페이지의 스트리밍 옵션.
 * @returns Processed message count and next keyset cursor. 처리된 메시지 수와 다음 키셋 커서.
 */
async function migrateMessagePage(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  options: {
    readonly cursor: MessageCursor | null;
    readonly hasNodes: boolean;
    readonly nowIso: string;
  },
): Promise<{ readonly count: number; readonly lastCursor: MessageCursor | null }> {
  const cursor = options.cursor;
  const msgResult =
    cursor === null
      ? await sql`
          SELECT id, position, role, content_text, content_encoded, sender_name, sent_time, generation_model, input_tokens, output_tokens
          FROM messages
          WHERE chat_id = ${chatId}
          ORDER BY position ASC, id ASC
          LIMIT ${MESSAGE_STREAM_BATCH}
        `.execute(trx)
      : await sql`
          SELECT id, position, role, content_text, content_encoded, sender_name, sent_time, generation_model, input_tokens, output_tokens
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

  const messages = msgResult.rows.map((raw) => messageRowSchema.parse(raw));
  const lastMessage = messages[messages.length - 1];
  const lastCursor: MessageCursor = {
    position: lastMessage.position,
    id: lastMessage.id,
  };
  const decoded = options.hasNodes
    ? await decodeMessageExtensionObjects(trx, chatId, messages)
    : { smallDecoded: new Map<string, SqlRow>(), largeIds: new Set<string>() };
  const buffers = createMessageBatchBuffers();

  for (const message of messages) {
    const ext = decoded.largeIds.has(message.id)
      ? await loadMessageExtensionObjectStreamed(trx, chatId, message.id)
      : (decoded.smallDecoded.get(message.id) ?? null);
    const doc = buildMessageDocument(message, ext);
    const split = splitMessage({
      id: message.id,
      chatId,
      position: normalizeLegacyPosition(message.position),
      data: parseMessageDocument(doc),
    });
    pushSplitMessageRows(buffers, chatId, split, options.nowIso);
    await flushMessageBatchBuffersIfLarge(trx, buffers);
  }
  await flushMessageBatchBuffers(trx, buffers);
  return { count: messages.length, lastCursor };
}

/**
 * Streams legacy `messages` and `message_extension_nodes` for every migrated chat
 * using bounded keyset pages of {@link MESSAGE_STREAM_BATCH} rows.
 * 마이그레이션된 모든 채팅의 레거시 `messages`와 `message_extension_nodes`를
 * {@link MESSAGE_STREAM_BATCH}행 키셋 페이지로 스트리밍 이관한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @param migratedChatIds - Valid migrated chat IDs. 유효하게 마이그레이션된 채팅 ID 집합.
 * @returns Chat IDs that received at least one message. 하나 이상의 메시지가 이관된 채팅 ID 목록.
 */
export async function migrateLegacyV3Messages(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  migratedChatIds: ReadonlySet<string>,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<string[]> {
  if (!existingTables.has("messages")) return [];
  const hasNodes = existingTables.has("message_extension_nodes");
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
      const page = await migrateMessagePage(trx, chatId, {
        cursor,
        hasNodes,
        nowIso,
      });
      if (page.count > 0) chatHasMessages = true;
      cursor = page.lastCursor;
      hasMore = page.count === MESSAGE_STREAM_BATCH;
    }

    if (chatHasMessages) affectedChatIds.push(chatId);
  }
  return affectedChatIds;
}
