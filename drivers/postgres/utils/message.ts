//TODO Files requiring code review
import { sql, type Kysely, type Transaction } from "kysely";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type { NodePostgresMessageSearchResult } from "../../../shared/protocol/databaseApi.ts";
import type { SqlCommitResult } from "../../../shared/protocol/src/sqlCommit.ts";
import type {
  RecentChat,
  SqlMessagePage,
} from "../../../shared/storage/src/sqlStorage.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { splitMessage } from "../relationalCodec.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";
import type {
  AttributeRow,
  MessageGenerationRow,
  MessagePromptSplit,
} from "../../common/relationalRows.ts";
import type { PostgresDatabase } from "../type.ts";
import {
  detachMessagesFromBranchGraph,
  ensureChatBranchGraph,
  linkIncomingMessagesToActiveBranches,
  loadActiveBranchMessagesMany,
  loadBranchPage,
} from "./branch.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

/** Aggregate row of one recent chat summary. */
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

/** Maps one recent-chat row onto its summary entry. */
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
 *
 * @param db - Kysely database instance.
 * @param rawLimit - Maximum number of recent chats to return (default 50, capped at 100).
 * @param activeChatId - Optional chat ID to pin at the top of the list.
 * @returns Ordered list of recent chat summaries.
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
              FROM chat.messages AS m
             WHERE m.chat_id = ch.id
             ORDER BY m.position DESC, m.sent_time DESC NULLS LAST, m.id DESC
             LIMIT 1) AS last_message_text
    FROM chat.chats AS ch
    JOIN character.characters AS c ON c.id = ch.character_id
    WHERE c.trash_time IS NULL
    ORDER BY CASE WHEN ch.id = ${activeId} THEN 1 ELSE 0 END DESC,
             CASE
               WHEN ch.id = ${activeId} THEN GREATEST(COALESCE(ch.last_message_time, 0), COALESCE(c.last_interaction_time, 0), 0)
               WHEN ch.last_message_time IS NOT NULL THEN ch.last_message_time
               WHEN ch.position = 0 THEN COALESCE(c.last_interaction_time, 0)
               ELSE 0
             END DESC,
             ch.id ASC
    LIMIT ${limit}
  `.execute(db);

  return result.rows.map(mapRecentChatRow);
}

/** Inputs of one message upsert inside an open transaction. */
type UpsertMessageInput = {
  chatId: string;
  messageId: string;
  position: number;
  data: unknown;
};

/** Core `chat.messages` columns written by one message upsert. */
type MessageCoreWrite = {
  chat_id: string;
  id: string;
  position: number;
  role: "user" | "char";
  content_text: string | null;
  content_binary: Buffer | null;
  saying_character_id: string | null;
  sent_time: number | null;
  sender_name: string | null;
  other_user: boolean | null;
  disabled_scope: "false" | "true" | "allBefore" | null;
  is_comment: boolean | null;
};

/** Inserts or updates the core `chat.messages` row. */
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
      updated_at: sql`now()`,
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
        updated_at: sql`now()`,
      }),
    )
    .execute();
}

/** Replaces the attribute rows of one message, deleting stale keys. */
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

  const attrKeys = attributes.map((a) => a.key);
  await trx
    .insertInto("chat.message_attributes")
    .values(
      attributes.map((a) => ({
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

  await trx
    .deleteFrom("chat.message_attributes")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .where("key", "not in", attrKeys)
    .execute();
}

/** Replaces the generation row of one message, deleting it when absent. */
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

/** Replaces the prompt-info row of one message, deleting it when absent. */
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

/** Replaces the prompt-toggle rows of one message, pruning stale positions. */
async function upsertMessagePromptToggles(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  prompt: MessagePromptSplit | null,
): Promise<void> {
  const toggles = prompt?.toggles ?? [];
  for (let start = 0; start < toggles.length; start += 500) {
    await trx
      .insertInto("chat.message_prompt_toggles")
      .values(toggles.slice(start, start + 500))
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

/** Replaces the prompt-item rows of one message, pruning stale positions. */
async function upsertMessagePromptItems(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  prompt: MessagePromptSplit | null,
): Promise<void> {
  const items = prompt?.items ?? [];
  if (items.length > 0) {
    await trx
      .insertInto("chat.message_prompt_items")
      .values(
        items.map((item) => ({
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
  await trx
    .deleteFrom("chat.message_prompt_items")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .where("position", ">=", items.length)
    .execute();
}

/**
 * Upserts a single split message and all of its child tables within an existing transaction.
 *
 * @param trx - Active database transaction.
 * @param input - Chat ID, message ID, position and raw payload to split and persist.
 * @returns Summary of the persisted message identity and position.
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
 * Saves one message atomically through the revision-guarded write path and links
 * it to the chat's active branch.
 *
 * @param db - Kysely database instance.
 * @param chatId - Owning chat ID.
 * @param message - Message payload including its position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Commit result containing the incremented revision.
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
  const rawId = objectProperty(message, "id");
  const chatIdText =
    typeof message.chatId === "string" && message.chatId.length > 0
      ? message.chatId
      : undefined;
  const fallbackId = typeof rawId === "string" ? rawId : undefined;
  const messageId = chatIdText ?? fallbackId;
  if (messageId === undefined || messageId.trim().length === 0) {
    throw new PostgresPayloadError("message must have a non-empty chatId");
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
 * Deletes a message from a chat, detaching it from the branch graph first.
 *
 * @param db - Kysely database instance.
 * @param chatId - Owning chat ID.
 * @param messageId - Message ID to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Commit result containing the incremented revision.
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
 *
 * @param db - Kysely database instance.
 * @param chatId - Chat ID to query.
 * @param options - Optional hydration mode (`"full"` or `"generation"`).
 * @returns Ordered messages along the active branch.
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
 * 단일 트랜잭션에서 여러 채팅의 활성 브랜치 메시지를 일괄 조회합니다.
 *
 * @param db - Kysely database instance. Kysely 데이터베이스 인스턴스입니다.
 * @param chatIds - Chat IDs to query. 조회할 채팅 ID 목록입니다.
 * @param options - Optional hydration mode (`"full"` or `"generation"`). 선택적 하이드레이션 모드(`"full"` 또는 `"generation"`)입니다.
 * @returns Map of chat ID to ordered active-branch messages. 채팅 ID별 활성 브랜치 메시지 배열 맵입니다.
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
 *
 * @param db - Kysely database instance.
 * @param chatId - Chat ID to query.
 * @param before - Optional exclusive upper message index; omit to read from the end.
 * @param limit - Maximum number of messages to return.
 * @returns Page result with messages, offset, total count, and `hasMore` flag.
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

/** Aggregate row of one message search hit. */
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

/** Maps one search hit row onto its result entry. */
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
 * Searches messages across active and/or cold storage using PostgreSQL full-text search.
 *
 * @param db - Kysely database instance.
 * @param rawQuery - Non-empty search query string (up to 1024 characters).
 * @param rawScope - Search scope (`"all"`, `"active"`, or `"cold"`).
 * @param rawLimit - Maximum number of results (default 50, capped at 500).
 * @returns Ranked search results with highlighted snippets.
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

  const result = await sql<MessageSearchRow>`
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
      ts_headline('simple', m.content_text, websearch_to_tsquery('simple', ${query}),
        'StartSel=<mark>, StopSel=</mark>, MaxWords=40, MinWords=12') AS snippet
    FROM chat.all_messages AS m
    LEFT JOIN chat.chats AS ch
      ON m.storage_state = 'active' AND ch.id = m.chat_id
    LEFT JOIN character.characters AS c ON c.id = ch.character_id
    LEFT JOIN cold.archives AS a
      ON m.storage_state = 'cold' AND a.id = m.archive_id
    WHERE m.content_text IS NOT NULL
      AND to_tsvector('simple', m.content_text) @@ websearch_to_tsquery('simple', ${query})
      AND (${scope}::text = 'all' OR m.storage_state = ${scope})
    ORDER BY ts_rank(to_tsvector('simple', m.content_text), websearch_to_tsquery('simple', ${query})) DESC,
             m.sent_time DESC NULLS LAST
    LIMIT ${limit}
  `.execute(db);

  return result.rows.map(mapMessageSearchRow);
}
