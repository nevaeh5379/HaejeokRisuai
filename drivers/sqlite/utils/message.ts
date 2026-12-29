//TODO Files requiring code review
import { sql, type Kysely, type Transaction } from "kysely";
import { z } from "zod";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type { NodePostgresMessageSearchResult } from "../../../shared/protocol/databaseApi.ts";
import type { SqlCommitResult } from "../../../shared/protocol/src/sqlCommit.ts";
import type {
  RecentChat,
  SqlMessagePage,
} from "../../../shared/storage/src/sqlStorage.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { splitMessage } from "../codecs/relationalCodec.ts";
import type {
  AttributeRow,
  MessageGenerationRow,
  MessagePromptSplit,
} from "../../common/relationalRows.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { chunkIds, safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import { sqliteIlike, sqliteNow } from "../kysely/sqlHelpers.ts";
import {
  detachMessagesFromBranchGraph,
  ensureChatBranchGraph,
  linkIncomingMessagesToActiveBranches,
  loadActiveBranchMessagesMany,
  loadBranchPage,
} from "./branch.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

/** Aggregate row of a recent chat summary. 최근 채팅 요약 집계 행. */
type RecentChatRow = {
  character_id: string;
  character_name: string;
  character_image: string | null;
  character_kind: "character" | "group";
  chat_id: string;
  chat_position: number;
  chat_name: string;
  folder_id: string | null;
  last_message_time: string | null;
  last_message_text: string | null;
};

/** Maps a recent-chat row to its summary entry. 최근 채팅 행을 요약 항목으로 변환한다. */
function mapRecentChatRow(row: RecentChatRow): RecentChat {
  return {
    characterId: row.character_id,
    characterName: row.character_name,
    characterImage: row.character_image ?? null,
    characterType: row.character_kind,
    chatId: row.chat_id,
    chatPosition: Number(row.chat_position),
    chatName: row.chat_name,
    folderId: row.folder_id ?? null,
    lastDate:
      row.last_message_time === null ? null : Number(row.last_message_time),
    lastMessage: row.last_message_text ?? "",
  };
}

/**
 * Lists recent chats across non-trashed characters, pinning `activeChatId` first when provided.
 * 삭제되지 않은 캐릭터의 최근 채팅을 조회한다. `activeChatId`가 있으면 맨 앞에 고정한다.
 */
export async function listRecentChats(
  db: Kysely<PostgresDatabase>,
  rawLimit?: number,
  activeChatId?: string,
): Promise<RecentChat[]> {
  const parsedLimit = Number.parseInt(String(rawLimit ?? 50), 10);
  const limit = Number.isSafeInteger(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), 100)
    : 50;
  const activeId = activeChatId ?? null;

  const result = await sql<RecentChatRow>`
    SELECT ch.character_id,
           c.name AS character_name,
           c.image AS character_image,
           c.kind AS character_kind,
           ch.id AS chat_id,
           ch.position AS chat_position,
           ch.name AS chat_name,
           ch.folder_id,
           ch.last_message_time,
           (SELECT m.content_text
              FROM chat__messages AS m
             WHERE m.chat_id = ch.id
             ORDER BY m.position DESC, (m.sent_time IS NULL) ASC, m.sent_time DESC, m.id DESC
             LIMIT 1) AS last_message_text
    FROM chat__chats AS ch
    JOIN character__characters AS c ON c.id = ch.character_id
    WHERE (c.trash_time IS NULL OR c.trash_time = 0)
    ORDER BY CASE WHEN ch.id = ${activeId} THEN 1 ELSE 0 END DESC,
             CASE
               WHEN ch.id = ${activeId} THEN MAX(COALESCE(ch.last_message_time, 0), COALESCE(c.last_interaction_time, 0), 0)
               WHEN ch.last_message_time IS NOT NULL THEN ch.last_message_time
               WHEN ch.position = 0 THEN COALESCE(c.last_interaction_time, 0)
               ELSE 0
             END DESC,
             ch.id ASC
    LIMIT ${limit}
  `.execute(db);

  return result.rows.map(mapRecentChatRow);
}

/** Inputs of a message upsert inside a transaction. 트랜잭션 내 메시지 업서트 입력. */
type UpsertMessageInput = {
  chatId: string;
  messageId: string;
  position: number;
  data: unknown;
};

/** Core `chat.messages` columns written by a message upsert. 메시지 업서트가 기록하는 `chat.messages` 핵심 컬럼. */
type MessageCoreWrite = {
  chat_id: string;
  id: string;
  position: number;
  role: "user" | "char";
  content_text: string | null;
  content_binary: Uint8Array | null;
  saying_character_id: string | null;
  sent_time: number | null;
  sender_name: string | null;
  other_user: boolean | null;
  disabled_scope: "false" | "true" | "allBefore" | null;
  is_comment: boolean | null;
};

/** Inserts or updates the core `chat.messages` row. `chat.messages` 핵심 행을 삽입하거나 갱신한다. */
async function upsertMessageCoreRow(
  trx: Transaction<PostgresDatabase>,
  core: MessageCoreWrite,
): Promise<void> {
  await trx
    .insertInto("chat.messages")
    .values({
      chat_id: core.chat_id,
      id: core.id,
      position: core.position,
      role: core.role,
      content_text: core.content_text,
      content_binary: core.content_binary,
      saying_character_id: core.saying_character_id,
      sent_time: core.sent_time,
      sender_name: core.sender_name,
      other_user: core.other_user,
      disabled_scope: core.disabled_scope,
      is_comment: core.is_comment,
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.columns(["chat_id", "id"]).doUpdateSet({
        position: core.position,
        role: core.role,
        content_text: core.content_text,
        content_binary: core.content_binary,
        saying_character_id: core.saying_character_id,
        sent_time: core.sent_time,
        sender_name: core.sender_name,
        other_user: core.other_user,
        disabled_scope: core.disabled_scope,
        is_comment: core.is_comment,
        updated_at: sqliteNow(),
      }),
    )
    .execute();
}

/** Replaces message attribute rows, deleting stale keys. 메시지 속성 행을 교체하고 남은 키를 삭제한다. */
async function upsertMessageAttributes(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  attributes: readonly AttributeRow[],
): Promise<void> {
  if (attributes.length === 0) {
    await trx
      .deleteFrom("chat.message_attributes")
      .where("chat_id", "=", chatId)
      .where("message_id", "=", messageId)
      .execute();
    return;
  }

  const attrKeys = new Set(attributes.map((a) => a.key));
  const batchSize = safeInsertBatchRows("sqlite", 4);
  for (let start = 0; start < attributes.length; start += batchSize) {
    const chunk = attributes.slice(start, start + batchSize);
    await trx
      .insertInto("chat.message_attributes")
      .values(
        chunk.map((a) => ({
          chat_id: chatId,
          message_id: messageId,
          key: a.key,
          value: JSON.stringify(a.value),
        })),
      )
      .onConflict((oc) =>
        oc
          .columns(["chat_id", "message_id", "key"])
          .doUpdateSet((eb) => ({ value: eb.ref("excluded.value") })),
      )
      .execute();
  }

  const existing = await trx
    .selectFrom("chat.message_attributes")
    .select("key")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .execute();
  const stale = existing
    .map((row) => row.key)
    .filter((key) => !attrKeys.has(key));
  for (const chunk of chunkIds(stale, "sqlite")) {
    await trx
      .deleteFrom("chat.message_attributes")
      .where("chat_id", "=", chatId)
      .where("message_id", "=", messageId)
      .where("key", "in", chunk)
      .execute();
  }
}

/** Replaces the message generation row, deleting it when absent. 메시지 생성 행을 교체하고 없으면 삭제한다. */
async function upsertMessageGeneration(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  generation: MessageGenerationRow | null,
): Promise<void> {
  if (!generation) {
    await trx
      .deleteFrom("chat.message_generation")
      .where("chat_id", "=", chatId)
      .where("message_id", "=", messageId)
      .execute();
    return;
  }

  const gen = generation;
  await trx
    .insertInto("chat.message_generation")
    .values(gen)
    .onConflict((oc) =>
      oc.columns(["chat_id", "message_id"]).doUpdateSet({
        model: gen.model,
        generation_id: gen.generation_id,
        input_tokens: gen.input_tokens,
        output_tokens: gen.output_tokens,
        max_context: gen.max_context,
        stage1_time: gen.stage1_time,
        stage2_time: gen.stage2_time,
        stage3_time: gen.stage3_time,
        stage4_time: gen.stage4_time,
      }),
    )
    .execute();
}

/** Replaces the message prompt-info row, deleting it when absent. 메시지 프롬프트 정보 행을 교체하고 없으면 삭제한다. */
async function upsertMessagePromptInfo(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  prompt: MessagePromptSplit | null,
): Promise<void> {
  const info = prompt?.info;
  if (!info) {
    await trx
      .deleteFrom("chat.message_prompt_info")
      .where("chat_id", "=", chatId)
      .where("message_id", "=", messageId)
      .execute();
    return;
  }

  await trx
    .insertInto("chat.message_prompt_info")
    .values(info)
    .onConflict((oc) =>
      oc
        .columns(["chat_id", "message_id"])
        .doUpdateSet({ prompt_name: info.prompt_name }),
    )
    .execute();
}

/** Replaces message prompt-toggle rows, pruning stale positions. 메시지 프롬프트 토글 행을 교체하고 남은 위치를 정리한다. */
async function upsertMessagePromptToggles(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  prompt: MessagePromptSplit | null,
): Promise<void> {
  const toggles = prompt?.toggles ?? [];
  const batchSize = safeInsertBatchRows("sqlite", 5);
  for (let start = 0; start < toggles.length; start += batchSize) {
    await trx
      .insertInto("chat.message_prompt_toggles")
      .values(toggles.slice(start, start + batchSize))
      .onConflict((oc) =>
        oc.columns(["chat_id", "message_id", "position"]).doUpdateSet((eb) => ({
          toggle_key: eb.ref("excluded.toggle_key"),
          toggle_value: eb.ref("excluded.toggle_value"),
        })),
      )
      .execute();
  }
  await trx
    .deleteFrom("chat.message_prompt_toggles")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .where("position", ">=", toggles.length)
    .execute();
}

/** Replaces message prompt-item rows, pruning stale positions. 메시지 프롬프트 항목 행을 교체하고 남은 위치를 정리한다. */
async function upsertMessagePromptItems(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  prompt: MessagePromptSplit | null,
): Promise<void> {
  const items = prompt?.items ?? [];
  if (items.length > 0) {
    const batchSize = safeInsertBatchRows("sqlite", 4);
    for (let start = 0; start < items.length; start += batchSize) {
      await trx
        .insertInto("chat.message_prompt_items")
        .values(
          items.slice(start, start + batchSize).map((item) => ({
            ...item,
            payload: JSON.stringify(item.payload),
          })),
        )
        .onConflict((oc) =>
          oc.columns(["chat_id", "message_id", "position"]).doUpdateSet((eb) => ({
            payload: eb.ref("excluded.payload"),
          })),
        )
        .execute();
    }
  }
  await trx
    .deleteFrom("chat.message_prompt_items")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .where("position", ">=", items.length)
    .execute();
}

/**
 * Upserts a split message and its child tables within an existing transaction.
 * 기존 트랜잭션에서 분리된 메시지와 자식 테이블을 업서트한다.
 */
export async function upsertMessageInTransaction(
  trx: Transaction<PostgresDatabase>,
  input: UpsertMessageInput,
): Promise<{ chatId: string; id: string; position: number }> {
  const split = splitMessage({
    id: input.messageId,
    chatId: input.chatId,
    position: input.position,
    data: input.data,
  });
  const core = split.core;

  await upsertMessageCoreRow(trx, core);
  await upsertMessageAttributes(trx, input.chatId, core.id, split.attributes);
  await upsertMessageGeneration(trx, input.chatId, core.id, split.generation);
  await upsertMessagePromptInfo(trx, input.chatId, core.id, split.prompt);
  await upsertMessagePromptToggles(trx, input.chatId, core.id, split.prompt);
  await upsertMessagePromptItems(trx, input.chatId, core.id, split.prompt);

  return { chatId: input.chatId, id: core.id, position: core.position };
}

/**
 * Batched write rows collected across messages before issuing bulk SQLite inserts.
 * 대량 SQLite INSERT 실행 전에 여러 메시지에서 수집한 배치 쓰기 행 묶음.
 */
interface BulkMessageWriteBatches {
  saved: Array<{ chatId: string; id: string; position: number }>;
  coreRows: MessageCoreWrite[];
  attrRows: Array<{
    chat_id: string;
    message_id: string;
    key: string;
    value: string;
  }>;
  genRows: MessageGenerationRow[];
  promptInfoRows: Array<{
    chat_id: string;
    message_id: string;
    prompt_name: string | null;
  }>;
  toggleRows: Array<{
    chat_id: string;
    message_id: string;
    position: number;
    toggle_key: string;
    toggle_value: string | null;
  }>;
  itemRows: Array<{
    chat_id: string;
    message_id: string;
    position: number;
    payload: string;
  }>;
}

/**
 * Appends optional prompt metadata, toggles, and items from a split message into write batches.
 * 분리된 메시지의 선택적 프롬프트 메타데이터·토글·아이템을 쓰기 배치에 추가한다.
 *
 * @param batches - Mutable bulk write batch accumulator. 변경 가능한 대량 쓰기 배치 누적기.
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param messageId - Owning message ID. 소유 메시지 ID.
 * @param prompt - Optional prompt section returned by `splitMessage`. `splitMessage`가 반환한 선택적 프롬프트 섹션.
 */
function appendSplitPromptRows(
  batches: BulkMessageWriteBatches,
  chatId: string,
  messageId: string,
  prompt: MessagePromptSplit | null,
): void {
  if (!prompt) return;
  batches.promptInfoRows.push({
    chat_id: chatId,
    message_id: messageId,
    prompt_name: prompt.info.prompt_name,
  });
  for (const toggle of prompt.toggles) {
    batches.toggleRows.push(toggle);
  }
  for (const item of prompt.items) {
    batches.itemRows.push({
      chat_id: item.chat_id,
      message_id: item.message_id,
      position: item.position,
      payload: JSON.stringify(item.payload),
    });
  }
}

/**
 * Splits every input message and gathers core and child table insert batches in memory.
 * 모든 입력 메시지를 분리해 코어 및 자식 테이블 삽입 배치를 메모리에 모은다.
 *
 * @param inputs - Messages to upsert. 업서트할 메시지 목록.
 * @returns Collected batch arrays for bulk upsert. 대량 업서트용으로 수집된 배치 배열 묶음.
 */
function collectBulkMessageWriteBatches(
  inputs: readonly UpsertMessageInput[],
): BulkMessageWriteBatches {
  const batches: BulkMessageWriteBatches = {
    saved: [],
    coreRows: [],
    attrRows: [],
    genRows: [],
    promptInfoRows: [],
    toggleRows: [],
    itemRows: [],
  };

  for (const input of inputs) {
    const split = splitMessage({
      id: input.messageId,
      chatId: input.chatId,
      position: input.position,
      data: input.data,
    });
    const core = split.core;
    batches.saved.push({
      chatId: input.chatId,
      id: core.id,
      position: core.position,
    });
    batches.coreRows.push({
      chat_id: core.chat_id,
      id: core.id,
      position: core.position,
      role: core.role,
      content_text: core.content_text,
      content_binary: core.content_binary,
      saying_character_id: core.saying_character_id,
      sent_time: core.sent_time,
      sender_name: core.sender_name,
      other_user: core.other_user,
      disabled_scope: core.disabled_scope,
      is_comment: core.is_comment,
    });
    for (const attr of split.attributes) {
      batches.attrRows.push({
        chat_id: input.chatId,
        message_id: core.id,
        key: attr.key,
        value: JSON.stringify(attr.value),
      });
    }
    if (split.generation) {
      batches.genRows.push(split.generation);
    }
    appendSplitPromptRows(batches, input.chatId, core.id, split.prompt);
  }

  return batches;
}

/**
 * Upserts message core rows in bind-limit-safe batches inside a transaction.
 * 트랜잭션 안에서 바인드 제한에 안전한 배치 크기로 메시지 코어 행을 업서트한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param coreRows - Core message rows to upsert. 업서트할 메시지 코어 행 목록.
 */
async function upsertBulkMessageCoreRows(
  trx: Transaction<PostgresDatabase>,
  coreRows: readonly MessageCoreWrite[],
): Promise<void> {
  const coreBatch = safeInsertBatchRows("sqlite", 13);
  for (let start = 0; start < coreRows.length; start += coreBatch) {
    const chunk = coreRows.slice(start, start + coreBatch);
    await trx
      .insertInto("chat.messages")
      .values(chunk.map((row) => ({ ...row, updated_at: sqliteNow() })))
      .onConflict((oc) =>
        oc.columns(["chat_id", "id"]).doUpdateSet((eb) => ({
          position: eb.ref("excluded.position"),
          role: eb.ref("excluded.role"),
          content_text: eb.ref("excluded.content_text"),
          content_binary: eb.ref("excluded.content_binary"),
          saying_character_id: eb.ref("excluded.saying_character_id"),
          sent_time: eb.ref("excluded.sent_time"),
          sender_name: eb.ref("excluded.sender_name"),
          other_user: eb.ref("excluded.other_user"),
          disabled_scope: eb.ref("excluded.disabled_scope"),
          is_comment: eb.ref("excluded.is_comment"),
          updated_at: sqliteNow(),
        })),
      )
      .execute();
  }
}

/**
 * Deletes stale child rows for the affected messages in chunked `IN` deletes.
 * 영향받은 메시지의 오래된 자식 행을 청크 단위 `IN` 삭제로 제거한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param saved - Saved chat/message ID pairs. 저장된 채팅·메시지 ID 쌍 목록.
 */
async function deleteStaleMessageChildRows(
  trx: Transaction<PostgresDatabase>,
  saved: readonly { chatId: string; id: string }[],
): Promise<void> {
  const idsByChat = new Map<string, string[]>();
  for (const row of saved) {
    const list = idsByChat.get(row.chatId);
    if (list) list.push(row.id);
    else idsByChat.set(row.chatId, [row.id]);
  }
  for (const [chatId, messageIds] of idsByChat) {
    for (const chunk of chunkIds(messageIds, "sqlite")) {
      await trx
        .deleteFrom("chat.message_attributes")
        .where("chat_id", "=", chatId)
        .where("message_id", "in", chunk)
        .execute();
      await trx
        .deleteFrom("chat.message_generation")
        .where("chat_id", "=", chatId)
        .where("message_id", "in", chunk)
        .execute();
      await trx
        .deleteFrom("chat.message_prompt_info")
        .where("chat_id", "=", chatId)
        .where("message_id", "in", chunk)
        .execute();
      await trx
        .deleteFrom("chat.message_prompt_toggles")
        .where("chat_id", "=", chatId)
        .where("message_id", "in", chunk)
        .execute();
      await trx
        .deleteFrom("chat.message_prompt_items")
        .where("chat_id", "=", chatId)
        .where("message_id", "in", chunk)
        .execute();
    }
  }
}

/**
 * Inserts message attribute and generation rows in bind-limit-safe batches.
 * 메시지 속성 및 생성 메타데이터 행을 바인드 제한에 안전한 배치 크기로 삽입한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param batches - Collected bulk write batches. 수집된 대량 쓰기 배치 묶음.
 */
async function insertBulkAttrAndGenRows(
  trx: Transaction<PostgresDatabase>,
  batches: BulkMessageWriteBatches,
): Promise<void> {
  const attrBatch = safeInsertBatchRows("sqlite", 4);
  for (let start = 0; start < batches.attrRows.length; start += attrBatch) {
    await trx
      .insertInto("chat.message_attributes")
      .values(batches.attrRows.slice(start, start + attrBatch))
      .execute();
  }
  const genBatch = safeInsertBatchRows("sqlite", 11);
  for (let start = 0; start < batches.genRows.length; start += genBatch) {
    await trx
      .insertInto("chat.message_generation")
      .values(batches.genRows.slice(start, start + genBatch))
      .execute();
  }
}

/**
 * Inserts prompt info, toggle, and item rows in bind-limit-safe batches.
 * 프롬프트 정보·토글·아이템 행을 바인드 제한에 안전한 배치 크기로 삽입한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param batches - Collected bulk write batches. 수집된 대량 쓰기 배치 묶음.
 */
async function insertBulkPromptRows(
  trx: Transaction<PostgresDatabase>,
  batches: BulkMessageWriteBatches,
): Promise<void> {
  const infoBatch = safeInsertBatchRows("sqlite", 3);
  for (let start = 0; start < batches.promptInfoRows.length; start += infoBatch) {
    await trx
      .insertInto("chat.message_prompt_info")
      .values(batches.promptInfoRows.slice(start, start + infoBatch))
      .execute();
  }
  const toggleBatch = safeInsertBatchRows("sqlite", 5);
  for (let start = 0; start < batches.toggleRows.length; start += toggleBatch) {
    await trx
      .insertInto("chat.message_prompt_toggles")
      .values(batches.toggleRows.slice(start, start + toggleBatch))
      .execute();
  }
  const itemBatch = safeInsertBatchRows("sqlite", 4);
  for (let start = 0; start < batches.itemRows.length; start += itemBatch) {
    await trx
      .insertInto("chat.message_prompt_items")
      .values(batches.itemRows.slice(start, start + itemBatch))
      .execute();
  }
}

/**
 * Inserts collected message child rows in SQLite bind-limit-safe batches.
 * 수집된 메시지 자식 행을 SQLite 바인드 제한에 안전한 배치 크기로 삽입한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param batches - Collected bulk write batches. 수집된 대량 쓰기 배치 묶음.
 */
async function insertBulkMessageChildRows(
  trx: Transaction<PostgresDatabase>,
  batches: BulkMessageWriteBatches,
): Promise<void> {
  await insertBulkAttrAndGenRows(trx, batches);
  await insertBulkPromptRows(trx, batches);
}

/**
 * Bulk-upserts split messages and their child tables inside a transaction with
 * batched INSERT statements and zero per-message SELECT queries (safe for
 * SQLite's 999 bind-variable limit and low-memory Android restores).
 * 트랜잭션 내에서 분리된 메시지 목록과 자식 테이블을 메시지별 SELECT 없이 배치 INSERT로
 * 대량 업서트한다(SQLite 999 바인드 한도 및 저메모리 안드로이드 복원 안전).
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param inputs - Messages to upsert. 업서트할 메시지 목록.
 * @returns Saved message positions. 저장된 메시지 위치 목록.
 */
export async function bulkUpsertMessagesInTransaction(
  trx: Transaction<PostgresDatabase>,
  inputs: readonly UpsertMessageInput[],
): Promise<Array<{ chatId: string; id: string; position: number }>> {
  if (inputs.length === 0) return [];

  const batches = collectBulkMessageWriteBatches(inputs);
  await upsertBulkMessageCoreRows(trx, batches.coreRows);
  await deleteStaleMessageChildRows(trx, batches.saved);
  await insertBulkMessageChildRows(trx, batches);
  return batches.saved;
}

const legacyMessageChatIdSchema = z.looseObject({
  chatId: z.string(),
});

/**
 * Saves one message atomically through the revision-guarded write path and links it to the active branch.
 * 리비전 검증 쓰기 경로로 메시지 하나를 원자적으로 저장하고 활성 브랜치에 연결한다.
 */
export async function saveMessage(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  message: Message & { position: number },
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  if (typeof chatId !== "string" || chatId.trim().length === 0) {
    throw new PostgresPayloadError("chatId must be a non-empty string");
  }
  const messageIdText =
    typeof message.id === "string" && message.id.length > 0
      ? message.id
      : undefined;
  const parsedLegacyChatId = legacyMessageChatIdSchema.safeParse(message);
  const fallbackChatId = parsedLegacyChatId.success
    ? parsedLegacyChatId.data.chatId
    : undefined;
  const messageId = messageIdText ?? fallbackChatId;
  if (messageId === undefined || messageId.trim().length === 0) {
    throw new PostgresPayloadError("message must have a non-empty id");
  }

  return db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const revision = await beginRevision(trx, "message:save");
    onRevision?.(revision);

    const saved = await upsertMessageInTransaction(trx, {
      chatId,
      messageId,
      position: message.position,
      data: message,
    });
    await ensureChatBranchGraph(trx, chatId);
    await linkIncomingMessagesToActiveBranches(trx, [saved]);

    return { revision };
  });
}

/**
 * Deletes a message from a chat after detaching it from the branch graph.
 * 브랜치 그래프에서 분리한 뒤 채팅에서 메시지를 삭제한다.
 */
export async function deleteMessage(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  messageId: string,
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  if (typeof chatId !== "string" || chatId.trim().length === 0) {
    throw new PostgresPayloadError("chatId must be a non-empty string");
  }
  if (typeof messageId !== "string" || messageId.trim().length === 0) {
    throw new PostgresPayloadError("messageId must be a non-empty string");
  }

  return db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const revision = await beginRevision(trx, "message:delete");
    onRevision?.(revision);

    await detachMessagesFromBranchGraph(trx, [{ chatId, ids: [messageId] }]);
    await trx
      .deleteFrom("chat.messages")
      .where("chat_id", "=", chatId)
      .where("id", "=", messageId)
      .execute();

    return { revision };
  });
}

/**
 * Lists all messages on the active branch of a chat.
 * 채팅의 활성 브랜치에 있는 모든 메시지를 조회한다.
 */
export async function listMessages(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  options?: { mode?: "full" | "generation" },
): Promise<Message[]> {
  if (typeof chatId !== "string" || chatId.trim().length === 0) {
    throw new PostgresPayloadError("chatId must be a non-empty string");
  }
  return db.transaction().execute(async (trx) => {
    const branchId = await ensureChatBranchGraph(trx, chatId);
    if (!branchId) return [];
    const page = await loadBranchPage(trx, chatId, branchId, {
      mode: options?.mode,
    });
    return page.messages;
  });
}

/**
 * Lists active-branch messages for multiple chats in a single transaction.
 * 단일 트랜잭션에서 여러 채팅의 활성 브랜치 메시지를 일괄 조회한다.
 *
 * @param db - Kysely database instance. Kysely 데이터베이스 인스턴스.
 * @param chatIds - Chat IDs to query. 조회할 채팅 ID 목록.
 * @param options - Optional hydration mode (`"full"` or `"generation"`). 선택적 하이드레이션 모드(`"full"` 또는 `"generation"`).
 * @returns Map of chat ID to ordered active-branch messages. 채팅 ID별 활성 브랜치 메시지 배열 맵.
 */
export async function listMessagesMany(
  db: Kysely<PostgresDatabase>,
  chatIds: readonly string[],
  options?: { mode?: "full" | "generation" },
): Promise<Record<string, Message[]>> {
  if (chatIds.length === 0) return {};
  return db.transaction().execute((trx) =>
    loadActiveBranchMessagesMany(trx, chatIds, options?.mode ?? "full"),
  );
}

/**
 * Loads a paginated slice of messages on the active branch of a chat.
 * 채팅 활성 브랜치의 메시지 페이지를 로드한다.
 */
export async function pageMessages(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  before: number | undefined,
  limit: number,
): Promise<SqlMessagePage> {
  if (typeof chatId !== "string" || chatId.trim().length === 0) {
    throw new PostgresPayloadError("chatId must be a non-empty string");
  }
  return db.transaction().execute(async (trx) => {
    const branchId = await ensureChatBranchGraph(trx, chatId);
    if (!branchId) {
      return { messages: [], offset: 0, total: 0, hasMore: false };
    }
    return loadBranchPage(trx, chatId, branchId, {
      before,
      limit,
      mode: "full",
    });
  });
}

/** Aggregate row of a message search hit. 메시지 검색 결과 집계 행. */
type MessageSearchRow = {
  storage_state: "active" | "cold";
  archive_id: string | null;
  character_id: string | null;
  character_name: string | null;
  chat_id: string | null;
  chat_name: string;
  message_id: string;
  position: number;
  role: "user" | "char";
  sent_time: string | null;
  sender_name: string | null;
  snippet: string;
};

/** Maps a search hit row to its result entry. 검색 결과 행을 반환 항목으로 변환한다. */
function mapMessageSearchRow(
  row: MessageSearchRow,
): NodePostgresMessageSearchResult {
  return {
    storageState: row.storage_state,
    archiveId: row.archive_id,
    characterId: row.character_id,
    characterName: row.character_name,
    chatId: row.chat_id,
    chatName: row.chat_name,
    messageId: row.message_id,
    position: Number(row.position),
    role: row.role,
    sentTime: row.sent_time === null ? null : Number(row.sent_time),
    senderName: row.sender_name,
    snippet: row.snippet,
  };
}

/**
 * Builds a highlighted `<mark>` snippet around the first case-insensitive match.
 * 첫 대소문자 무시 일치 위치 주변의 `<mark>` 강조 스니펫을 생성한다.
 *
 * @param text - Full message content text. 전체 메시지 본문.
 * @param query - Trimmed search query string. 앞뒤 공백을 제거한 검색어.
 * @returns Highlighted snippet string. 강조된 스니펫 문자열.
 */
function buildSearchSnippet(text: string, query: string): string {
  const maxLen = 180;
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);
  if (idx === -1) {
    return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
  }
  const pad = Math.max(0, Math.floor((maxLen - query.length) / 2));
  const start = Math.max(0, idx - pad);
  const end = Math.min(text.length, idx + query.length + pad);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, idx)}<mark>${text.slice(idx, idx + query.length)}</mark>${text.slice(idx + query.length, end)}${suffix}`;
}

/**
 * Searches messages across active and/or cold storage using case-insensitive substring matching.
 * 대소문자 무시 부분 문자열 검색으로 활성/콜드 스토리지 메시지를 검색한다.
 */
export async function searchMessages(
  db: Kysely<PostgresDatabase>,
  rawQuery: string,
  rawScope: "all" | "active" | "cold" = "all",
  rawLimit = 50,
): Promise<NodePostgresMessageSearchResult[]> {
  const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
  if (!query) {
    throw new PostgresPayloadError("search query must be a non-empty string");
  }
  if (query.length > 1024) {
    throw new PostgresPayloadError(
      "search query must be at most 1024 characters",
    );
  }

  const scope =
    rawScope === "active" || rawScope === "cold" ? rawScope : "all";
  const parsedLimit = Number.parseInt(String(rawLimit), 10);
  const limit = Number.isSafeInteger(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), 500)
    : 50;

  const escaped = `%${query.replace(/([%_\\])/g, "\\$1")}%`;
  const scopeFilter =
    scope === "all" ? sql`` : sql`AND m.storage_state = ${scope}`;

  const result = await sql<
    Omit<MessageSearchRow, "snippet"> & { content_text: string }
  >`
    SELECT
      m.storage_state,
      m.archive_id,
      COALESCE(ch.character_id, a.owner_character_id) AS character_id,
      COALESCE(c.name, a.character_name) AS character_name,
      m.chat_id,
      COALESCE(ch.name, '') AS chat_name,
      m.message_id,
      m.position,
      m.role,
      m.sent_time,
      m.sender_name,
      m.content_text
    FROM chat__all_messages AS m
    LEFT JOIN chat__chats AS ch
      ON m.storage_state = 'active' AND ch.id = m.chat_id
    LEFT JOIN character__characters AS c ON c.id = ch.character_id
    LEFT JOIN cold__archives AS a
      ON m.storage_state = 'cold' AND a.id = m.archive_id
    WHERE m.content_text IS NOT NULL
      AND ${sqliteIlike(sql`m.content_text`, escaped)}
      ${scopeFilter}
    ORDER BY (m.sent_time IS NULL) ASC, m.sent_time DESC
    LIMIT ${limit}
  `.execute(db);

  return result.rows.map((row) =>
    mapMessageSearchRow({
      ...row,
      snippet: buildSearchSnippet(row.content_text, query),
    }),
  );
}
