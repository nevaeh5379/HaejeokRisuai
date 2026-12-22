import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import {
  splitCharacter,
  splitChat,
  splitMessage,
} from "../codecs/relationalCodec.ts";
import { decodeUtf16LeBase64 } from "../kysely/binaryEncoding.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import {
  asJsonObject,
  decodeExtensionNodes,
  extensionNodeRowSchema,
  mergeExtensionObject,
  type ExtensionNodeRow,
} from "./extensionNodes.ts";
import {
  MESSAGE_STREAM_BATCH,
  applyGenerationInfo,
  characterTagRowSchema,
  createMessageBatchBuffers,
  flushMessageBatchBuffers,
  idRowSchema,
  normalizeLegacyPosition,
  pushSplitMessageRows,
  writeCharacterSplit,
  writeChatSplit,
  type SqliteMigrationProgressCallback,
} from "./migrationHelpers.ts";

const characterRowSchema = z.object({
  id: z.string(),
  position: z.number(),
  kind: z.string(),
  name: z.string(),
  image: z.string().nullable(),
  trash_time: z.number().nullable(),
  creation_time: z.number().nullable(),
  modification_time: z.number().nullable(),
  last_interaction_time: z.number().nullable(),
});
const chatRowSchema = z.object({
  id: z.string(),
  character_id: z.string(),
  position: z.number(),
  name: z.string(),
  note: z.string(),
  folder_id: z.string().nullable(),
  last_message_time: z.number().nullable(),
});
const messageRowSchema = z.object({
  id: z.string(),
  position: z.number(),
  role: z.string(),
  content_text: z.string().nullable(),
  content_encoded: z.string().nullable(),
  sender_name: z.string().nullable(),
  sent_time: z.number().nullable(),
  generation_model: z.string().nullable(),
  input_tokens: z.number().nullable(),
  output_tokens: z.number().nullable(),
});
const keyedExtensionNodeRowSchema = extensionNodeRowSchema.extend({
  message_id: z.string(),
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
): JsonObject {
  const base: JsonObject = {
    type: row.kind === "group" ? "group" : "character",
    name: row.name,
    tags,
  };
  if (row.image !== null) base.image = row.image;
  if (row.trash_time !== null) base.trashTime = row.trash_time;
  if (row.creation_time !== null) base.creation_date = row.creation_time;
  if (row.modification_time !== null) {
    base.modification_date = row.modification_time;
  }
  if (row.last_interaction_time !== null) {
    base.lastInteraction = row.last_interaction_time;
  }
  return base;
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

    let nodes: ExtensionNodeRow[] = [];
    if (hasNodes) {
      const nodeResult = await sql`
        SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
        FROM character_extension_nodes
        WHERE character_id = ${id}
        ORDER BY node_id ASC
      `.execute(trx);
      nodes = nodeResult.rows.map((n) => extensionNodeRowSchema.parse(n));
    }

    const base = buildCharacterBase(row, tags);
    const merged = mergeExtensionObject(base, nodes);
    const split = splitCharacter({
      id: row.id,
      position: normalizeLegacyPosition(row.position),
      data: merged,
    });
    await writeCharacterSplit(trx, row.id, split);
    migratedIds.add(row.id);
  }
  return migratedIds;
}

/**
 * Loads legacy `chat_extension_nodes` for one chat.
 * 단일 채팅의 레거시 `chat_extension_nodes`를 조회한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Chat identifier. 채팅 식별자.
 * @returns Validated extension node rows. 검증된 확장 노드 행 배열.
 */
async function loadChatExtensionNodes(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
): Promise<ExtensionNodeRow[]> {
  const nodeResult = await sql`
    SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
    FROM chat_extension_nodes
    WHERE chat_id = ${chatId}
    ORDER BY node_id ASC
  `.execute(trx);
  return nodeResult.rows.map((n) => extensionNodeRowSchema.parse(n));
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
    const rowResult = await sql`
      SELECT id, character_id, position, name, note, folder_id, last_message_time
      FROM chats
      WHERE id = ${id}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const row = chatRowSchema.parse(firstRow);
    if (!migratedCharacterIds.has(row.character_id)) continue;

    const nodes = hasNodes ? await loadChatExtensionNodes(trx, id) : [];
    const base: JsonObject = { name: row.name, note: row.note };
    if (row.folder_id !== null) base.folderId = row.folder_id;
    if (row.last_message_time !== null) base.lastDate = row.last_message_time;

    const merged = mergeExtensionObject(base, nodes);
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
 * Merges core legacy v3 message columns and `generationInfo` with decoded
 * `message_extension_nodes`.
 * 레거시 v3 메시지 핵심 컬럼 및 `generationInfo`를 디코딩된 `message_extension_nodes`와 병합한다.
 *
 * @param row - Validated legacy message row. 검증된 레거시 메시지 행.
 * @param nodes - Extension node rows belonging to that message. 해당 메시지의 확장 노드 행 목록.
 * @returns Combined message object ready for `splitMessage`. `splitMessage`에 전달할 병합된 메시지 객체.
 */
function buildMessageDocument(
  row: LegacyV3MessageRow,
  nodes: readonly ExtensionNodeRow[],
): JsonObject {
  const decoded = asJsonObject(decodeExtensionNodes(nodes)) ?? {};
  const content =
    row.content_encoded !== null
      ? decodeUtf16LeBase64(row.content_encoded)
      : (row.content_text ?? "");

  const merged: JsonObject = {
    ...decoded,
    role: row.role === "char" ? "char" : "user",
    data: content,
  };
  if (row.sender_name !== null) merged.name = row.sender_name;
  if (row.sent_time !== null) merged.time = row.sent_time;
  applyGenerationInfo(merged, decoded.generationInfo, {
    model: row.generation_model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
  });
  return merged;
}

/**
 * Loads `message_extension_nodes` for a single streamed page of messages.
 * 스트리밍된 단일 메시지 페이지의 `message_extension_nodes`를 조회한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param messages - Message rows in the current page. 현재 페이지의 메시지 행 목록.
 * @returns Extension node lists keyed by message ID. 메시지 ID별 확장 노드 목록 맵.
 */
async function loadMessageExtensionNodes(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  messages: readonly LegacyV3MessageRow[],
): Promise<Map<string, ExtensionNodeRow[]>> {
  const nodesByMessage = new Map<string, ExtensionNodeRow[]>();
  const placeholders = sql.join(
    messages.map((m) => sql`${m.id}`),
    sql`, `,
  );
  const nodeResult = await sql`
    SELECT message_id, node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
    FROM message_extension_nodes
    WHERE chat_id = ${chatId} AND message_id IN (${placeholders})
    ORDER BY message_id ASC, node_id ASC
  `.execute(trx);
  for (const rawNode of nodeResult.rows) {
    const parsed = keyedExtensionNodeRowSchema.parse(rawNode);
    const { message_id: messageId, ...node } = parsed;
    const bucket = nodesByMessage.get(messageId);
    if (bucket) {
      bucket.push(node);
    } else {
      nodesByMessage.set(messageId, [node]);
    }
  }
  return nodesByMessage;
}

/**
 * Streams and inserts one page of legacy v3 messages for a chat.
 * 단일 채팅의 레거시 v3 메시지 한 페이지를 스트리밍하여 삽입한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param options - Streaming options for this page. 이 페이지의 스트리밍 옵션.
 * @returns Number of messages processed in this page. 이 페이지에서 처리된 메시지 수.
 */
async function migrateMessagePage(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  options: {
    readonly offset: number;
    readonly hasNodes: boolean;
    readonly nowIso: string;
  },
): Promise<number> {
  const msgResult = await sql`
    SELECT id, position, role, content_text, content_encoded, sender_name, sent_time, generation_model, input_tokens, output_tokens
    FROM messages
    WHERE chat_id = ${chatId}
    ORDER BY position ASC, id ASC
    LIMIT ${MESSAGE_STREAM_BATCH} OFFSET ${options.offset}
  `.execute(trx);
  if (msgResult.rows.length === 0) return 0;

  const messages = msgResult.rows.map((raw) => messageRowSchema.parse(raw));
  const nodesByMessage = options.hasNodes
    ? await loadMessageExtensionNodes(trx, chatId, messages)
    : new Map<string, ExtensionNodeRow[]>();
  const buffers = createMessageBatchBuffers();

  for (const message of messages) {
    const doc = buildMessageDocument(
      message,
      nodesByMessage.get(message.id) ?? [],
    );
    const split = splitMessage({
      id: message.id,
      chatId,
      position: normalizeLegacyPosition(message.position),
      data: doc,
    });
    pushSplitMessageRows(buffers, chatId, split, options.nowIso);
  }
  await flushMessageBatchBuffers(trx, buffers);
  return messages.length;
}

/**
 * Streams legacy `messages` and `message_extension_nodes` for every migrated chat
 * in chunks of 200 rows.
 * 마이그레이션된 모든 채팅의 레거시 `messages`와 `message_extension_nodes`를 200행 청크로 스트리밍 이관한다.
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
    let offset = 0;
    let chatHasMessages = false;
    let hasMore = true;

    while (hasMore) {
      const count = await migrateMessagePage(trx, chatId, {
        offset,
        hasNodes,
        nowIso,
      });
      if (count > 0) chatHasMessages = true;
      offset += count;
      hasMore = count === MESSAGE_STREAM_BATCH;
    }

    if (chatHasMessages) affectedChatIds.push(chatId);
  }
  return affectedChatIds;
}
