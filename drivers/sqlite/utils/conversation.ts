//TODO Files requiring code review
import type { NodePostgresMessageSearchResult } from "../../../shared/protocol/databaseApi.ts";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import type { SqlCommitResult } from "../../../shared/protocol/src/sqlCommit.ts";
import type {
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchReason,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
  SqlMessagePage,
} from "../../../shared/storage/src/sqlStorage.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { messageSchema } from "../../common/domainSchemas.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision } from "./revision.ts";
import {
  chatBranchReasonSchema,
  idDataJsonRowSchema,
  idStringRowSchema,
  messageRoleSchema,
  totalRowSchema,
} from "./rowSchemas.ts";

const branchIdRowSchema = z.object({ branch_id: z.string() });
const messageIdRowSchema = z.object({ message_id: z.string() });
const headMessageIdRowSchema = z.object({
  head_message_id: z.string().nullable(),
});
const parentMessageIdRowSchema = z.object({
  parent_message_id: z.string().nullable(),
});
const branchRowSchema = z.object({
  id: z.string(),
  chat_id: z.string(),
  parent_branch_id: z.string().nullable(),
  fork_message_id: z.string().nullable(),
  head_message_id: z.string().nullable(),
  reason: chatBranchReasonSchema,
  created_at: z.number(),
});
const activeSearchRowSchema = z.object({
  character_id: z.string().nullable(),
  character_name: z.string().nullable(),
  chat_id: z.string(),
  chat_name: z.string(),
  message_id: z.string(),
  position: z.number(),
  role: messageRoleSchema,
  sent_time: z.number().nullable(),
  sender_name: z.string().nullable(),
  content_text: z.string(),
});
const coldSearchRowSchema = z.object({
  archive_id: z.string(),
  message_id: z.string(),
  position: z.number(),
  role: messageRoleSchema,
  sent_time: z.number().nullable(),
  sender_name: z.string().nullable(),
  content_text: z.string(),
});
const branchGraphMessageRowSchema = z.object({
  id: z.string(),
  position: z.number(),
  data_json: z.string(),
  parent_message_id: z.string().nullable(),
  origin_branch_id: z.string(),
});
const legacyMessageIdSchema = z.object({ id: z.string().min(1) });

export {
  countCharacters,
  listCharacters,
  searchCharactersByTag,
  searchCharactersByName,
  assertCharacterExists,
  createCharacter,
  readCharacter,
  readManyCharacters,
  updateCharacter,
  maxCharacterPosition,
  assertGroupExists,
  createGroup,
  readGroup,
  readManyGroups,
  updateGroup,
} from "./conversationCharacters.ts";

export {
  assertChatExists,
  readChat,
  readManyChats,
  updateChat,
  countChats,
  listChats,
  createChat,
  deleteChat,
  moveChat,
  maxChatPosition,
  listChatFolders,
  createChatFolder,
  updateChatFolder,
  deleteChatFolder,
  moveChatFolder,
  listRecentChats,
} from "./conversationChats.ts";

// ── Branch & Message Helpers ─────────────────────────────────────────────

interface BranchRow {
  id: string;
  chat_id: string;
  parent_branch_id: string | null;
  fork_message_id: string | null;
  head_message_id: string | null;
  reason: SqlChatBranchReason;
  created_at: number;
}

function parseMessage(value: string, messageId: string): Message {
  const parsed = parseJsonObject(JSON.parse(value));
  return messageSchema.parse(
    parsed ? { ...parsed, chatId: messageId } : parsed,
  );
}

function mapBranch(row: BranchRow): SqlChatBranchSummary {
  return {
    id: row.id,
    chatId: row.chat_id,
    ...(row.parent_branch_id ? { parentBranchId: row.parent_branch_id } : {}),
    ...(row.fork_message_id ? { forkMessageId: row.fork_message_id } : {}),
    ...(row.head_message_id ? { headMessageId: row.head_message_id } : {}),
    reason: row.reason,
    createdAt: Number(row.created_at),
  };
}

/**
 * Ensures the root branch, linear message links, and active branch pointer exist for a chat.
 *
 * @param tx - SQLite executor.
 * @param chatId - Chat ID.
 * @returns Active branch ID, or `null` if the chat does not exist.
 */
export async function ensureChatBranchGraph(
  tx: ISqliteExecutor,
  chatId: string,
): Promise<string | null> {
  const existing = await queryRows(
    tx,
    branchIdRowSchema,
    "SELECT branch_id FROM chat_active_branches WHERE chat_id = ?",
    [chatId],
  );
  if (existing.length > 0) return existing[0].branch_id;

  const chatRows = await queryRows(
    tx,
    idStringRowSchema,
    "SELECT id FROM chats WHERE id = ?",
    [chatId],
  );
  if (chatRows.length === 0) return null;

  const rootId = `${chatId}:root`;
  const msgs = await queryRows(
    tx,
    idStringRowSchema,
    "SELECT id FROM messages WHERE chat_id = ? ORDER BY position ASC, id ASC",
    [chatId],
  );
  const headId = msgs.length > 0 ? msgs[msgs.length - 1].id : null;

  await tx.execute(
    `INSERT OR IGNORE INTO chat_branches (chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at)
     VALUES (?, ?, NULL, NULL, ?, 'root', 0)`,
    [chatId, rootId, headId],
  );

  for (let i = 0; i < msgs.length; i++) {
    const parentId = i === 0 ? null : msgs[i - 1].id;
    await tx.execute(
      `INSERT OR IGNORE INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
       VALUES (?, ?, ?, ?)`,
      [chatId, msgs[i].id, parentId, rootId],
    );
  }

  await tx.execute(
    "INSERT OR IGNORE INTO chat_active_branches (chat_id, branch_id) VALUES (?, ?)",
    [chatId, rootId],
  );

  return rootId;
}

export interface UpsertMessageInput {
  chatId: string;
  messageId: string;
  position: number;
  message: JsonObject;
}

function generationValues(generation: JsonObject | null): JsonSafeValue[] {
  return [
    typeof generation?.model === "string" ? generation.model : null,
    typeof generation?.inputTokens === "number"
      ? generation.inputTokens
      : null,
    typeof generation?.outputTokens === "number"
      ? generation.outputTokens
      : null,
  ];
}

function messageInsertValues(input: UpsertMessageInput): JsonSafeValue[] {
  const generation = parseJsonObject(input.message.generationInfo);
  const { chatId, messageId, position, message } = input;
  return [
    chatId,
    messageId,
    position,
    message.role === "user" ? "user" : "char",
    typeof message.data === "string" ? message.data : null,
    typeof message.time === "number" ? message.time : null,
    typeof message.name === "string" ? message.name : null,
    ...generationValues(generation),
    JSON.stringify({ ...message, chatId: messageId }),
    Date.now(),
  ];
}

type JsonSafeValue =
  | string
  | number
  | boolean
  | null;

async function insertMessageRow(
  tx: ISqliteExecutor,
  input: UpsertMessageInput,
): Promise<void> {
  await tx.execute(
    `INSERT INTO messages (chat_id, id, position, role, content_text, sent_time, sender_name, model, input_tokens, output_tokens, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id, id) DO UPDATE SET
       position = excluded.position,
       role = excluded.role,
       content_text = excluded.content_text,
       sent_time = excluded.sent_time,
       sender_name = excluded.sender_name,
       model = excluded.model,
       input_tokens = excluded.input_tokens,
       output_tokens = excluded.output_tokens,
       data_json = excluded.data_json,
       updated_at = excluded.updated_at`,
    messageInsertValues(input),
  );
}

async function updateChatMessageTime(
  tx: ISqliteExecutor,
  input: UpsertMessageInput,
): Promise<void> {
  const sentTime = input.message.time;
  if (typeof sentTime !== "number") return;
  await tx.execute(
    `UPDATE chats SET last_message_time = MAX(COALESCE(last_message_time, 0), ?), updated_at = ?
     WHERE id = ?`,
    [sentTime, Date.now(), input.chatId],
  );
}

async function linkMessageToBranch(
  tx: ISqliteExecutor,
  input: UpsertMessageInput,
  branchId: string,
): Promise<void> {
  const existing = await queryRows(
    tx,
    messageIdRowSchema,
    "SELECT message_id FROM message_branch_links WHERE chat_id = ? AND message_id = ?",
    [input.chatId, input.messageId],
  );
  if (existing.length > 0) return;
  const branches = await queryRows(
    tx,
    headMessageIdRowSchema,
    "SELECT head_message_id FROM chat_branches WHERE chat_id = ? AND id = ?",
    [input.chatId, branchId],
  );
  const parentId = branches[0]?.head_message_id ?? null;
  await tx.execute(
    `INSERT INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
     VALUES (?, ?, ?, ?)`,
    [input.chatId, input.messageId, parentId, branchId],
  );
  await tx.execute(
    "UPDATE chat_branches SET head_message_id = ? WHERE chat_id = ? AND id = ?",
    [input.messageId, input.chatId, branchId],
  );
}

/** Upserts a message row and links it to the active branch. */
export async function upsertMessageInTrx(
  tx: ISqliteExecutor,
  input: UpsertMessageInput,
): Promise<void> {
  await insertMessageRow(tx, input);
  await updateChatMessageTime(tx, input);
  const branchId = await ensureChatBranchGraph(tx, input.chatId);
  if (branchId) await linkMessageToBranch(tx, input, branchId);
}

/**
 * Detaches a message from the branch graph before deleting it.
 *
 * @param tx - Active transactional SQLite executor.
 * @param chatId - Chat ID.
 * @param messageId - Message ID being removed.
 */
export async function detachMessageFromBranch(
  tx: ISqliteExecutor,
  chatId: string,
  messageId: string,
): Promise<void> {
  const removed = await queryRows(
    tx,
    parentMessageIdRowSchema,
    "SELECT parent_message_id FROM message_branch_links WHERE chat_id = ? AND message_id = ?",
    [chatId, messageId],
  );
  const parentId = removed[0]?.parent_message_id ?? null;

  await tx.execute(
    "UPDATE message_branch_links SET parent_message_id = ? WHERE chat_id = ? AND parent_message_id = ?",
    [parentId, chatId, messageId],
  );
  await tx.execute(
    "UPDATE chat_branches SET head_message_id = ? WHERE chat_id = ? AND head_message_id = ?",
    [parentId, chatId, messageId],
  );
  await tx.execute(
    "UPDATE chat_branches SET fork_message_id = NULL WHERE chat_id = ? AND fork_message_id = ?",
    [chatId, messageId],
  );
  await tx.execute(
    "DELETE FROM message_branch_links WHERE chat_id = ? AND message_id = ?",
    [chatId, messageId],
  );
}

/**
 * Saves one message atomically with revision tracking.
 *
 * @param db - SQLite executor.
 * @param chatId - Owning chat ID.
 * @param message - Message payload including position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Commit result containing the new revision.
 */
export async function saveMessage(
  db: ISqliteExecutor,
  chatId: string,
  message: Message & { position: number },
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  let messageId: string | null = null;
  if (typeof message.chatId === "string" && message.chatId.length > 0) {
    messageId = message.chatId;
  } else {
    const parsedId = legacyMessageIdSchema.safeParse(message);
    if (parsedId.success) messageId = parsedId.data.id;
  }
  if (!messageId) {
    throw new StoragePayloadError("message must have a non-empty chatId");
  }
  const messageData = parseJsonObject(message) ?? {};
  return db.transaction(async (tx) => {
    const revision = await beginSqliteRevision(tx, "message:save");
    onRevision?.(revision.storageRevision);
    await upsertMessageInTrx(tx, {
      chatId,
      messageId,
      position: message.position,
      message: messageData,
    });
    return { revision: revision.storageRevision };
  });
}

/**
 * Deletes a message from a chat atomically, detaching it from the branch graph first.
 *
 * @param db - SQLite executor.
 * @param chatId - Owning chat ID.
 * @param messageId - Message ID to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Commit result containing the new revision.
 */
export async function deleteMessage(
  db: ISqliteExecutor,
  chatId: string,
  messageId: string,
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  return db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "message:delete");
    onRevision?.(rev.storageRevision);
    await detachMessageFromBranch(tx, chatId, messageId);
    await tx.execute("DELETE FROM messages WHERE chat_id = ? AND id = ?", [
      chatId,
      messageId,
    ]);
    return { revision: rev.storageRevision };
  });
}

async function loadBranchPathPage(
  db: ISqliteExecutor,
  chatId: string,
  branchId: string,
  options: { before?: number; limit?: number } = {},
): Promise<SqlMessagePage> {
  const countRows = await queryRows(db, totalRowSchema, `WITH RECURSIVE branch_path(message_id) AS (
       SELECT head_message_id FROM chat_branches WHERE chat_id = ? AND id = ?
       UNION ALL
       SELECT links.parent_message_id
       FROM branch_path path
       JOIN message_branch_links links
         ON links.chat_id = ? AND links.message_id = path.message_id
       WHERE links.parent_message_id IS NOT NULL
     )
     SELECT COUNT(message_id) AS total FROM branch_path`,
    [chatId, branchId, chatId],
  );
  const total = Number(countRows[0]?.total ?? 0);
  const end =
    options.before === undefined
      ? total
      : Math.max(0, Math.min(total, Math.floor(Number(options.before) || 0)));
  const requestedLimit =
    options.limit === undefined
      ? end
      : Math.max(1, Math.floor(Number(options.limit) || 1));
  const offset = Math.max(0, end - requestedLimit);
  const pageSize = Math.max(0, end - offset);
  if (pageSize === 0) {
    return { messages: [], offset, total, hasMore: offset > 0 };
  }

  const rows = await queryRows(db, idDataJsonRowSchema, `WITH RECURSIVE branch_path(message_id, depth) AS (
       SELECT head_message_id, 0 FROM chat_branches WHERE chat_id = ? AND id = ?
       UNION ALL
       SELECT links.parent_message_id, path.depth + 1
       FROM branch_path path
       JOIN message_branch_links links
         ON links.chat_id = ? AND links.message_id = path.message_id
       WHERE links.parent_message_id IS NOT NULL
     )
     SELECT m.id, m.data_json
     FROM branch_path p
     JOIN messages m ON m.chat_id = ? AND m.id = p.message_id
     ORDER BY p.depth DESC
     LIMIT ? OFFSET ?`,
    [chatId, branchId, chatId, chatId, pageSize, offset],
  );

  return {
    messages: rows.map((r) => parseMessage(r.data_json, r.id)),
    offset,
    total,
    hasMore: offset > 0,
  };
}

/**
 * Lists all messages on the active branch of a chat.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @returns Ordered messages along the active branch.
 */
export async function listMessages(
  db: ISqliteExecutor,
  chatId: string,
): Promise<Message[]> {
  return db.transaction(async (tx) => {
    const branchId = await ensureChatBranchGraph(tx, chatId);
    if (!branchId) return [];
    const page = await loadBranchPathPage(tx, chatId, branchId);
    return page.messages;
  });
}

/**
 * Lists active-branch messages for multiple chats in a single transaction.
 * 단일 트랜잭션에서 여러 채팅의 활성 브랜치 메시지를 일괄 조회한다.
 */
export async function listMessagesMany(
  db: ISqliteExecutor,
  chatIds: readonly string[],
): Promise<Record<string, Message[]>> {
  const uniqueIds = [
    ...new Set(chatIds.filter((id) => typeof id === "string" && id.trim().length > 0)),
  ];
  const result: Record<string, Message[]> = {};
  for (const id of uniqueIds) {
    result[id] = [];
  }
  if (uniqueIds.length === 0) return result;

  return db.transaction(async (tx) => {
    for (const chatId of uniqueIds) {
      const branchId = await ensureChatBranchGraph(tx, chatId);
      if (!branchId) continue;
      const page = await loadBranchPathPage(tx, chatId, branchId);
      result[chatId] = page.messages;
    }
    return result;
  });
}

/**
 * Loads a paginated slice of messages on the active branch of a chat.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @param before - Optional exclusive upper message index.
 * @param limit - Maximum number of messages to return.
 * @returns Paginated message result.
 */
export async function pageMessages(
  db: ISqliteExecutor,
  chatId: string,
  before: number | undefined,
  limit: number,
): Promise<SqlMessagePage> {
  return db.transaction(async (tx) => {
    const branchId = await ensureChatBranchGraph(tx, chatId);
    if (!branchId) return { messages: [], offset: 0, total: 0, hasMore: false };
    return loadBranchPathPage(tx, chatId, branchId, { before, limit });
  });
}

/**
 * Searches messages across active and/or cold storage using case-insensitive substring matching.
 *
 * @param db - SQLite executor.
 * @param rawQuery - Search query string.
 * @param scope - Search scope (`"all"`, `"active"`, or `"cold"`).
 * @param rawLimit - Maximum results (default 50, capped at 500).
 * @returns Matching search results with snippets.
 */
async function searchActiveMessages(
  db: ISqliteExecutor,
  pattern: string,
  limit: number,
): Promise<NodePostgresMessageSearchResult[]> {
  const rows = await queryRows(
    db,
    activeSearchRowSchema,
    `SELECT ch.character_id, c.name AS character_name, m.chat_id, ch.name AS chat_name,
            m.id AS message_id, m.position, m.role, m.sent_time, m.sender_name, m.content_text
     FROM messages m
     JOIN chats ch ON ch.id = m.chat_id
     LEFT JOIN characters c ON c.id = ch.character_id
     WHERE m.content_text IS NOT NULL AND LOWER(m.content_text) LIKE ?
     ORDER BY COALESCE(m.sent_time, 0) DESC
     LIMIT ?`,
    [pattern, limit],
  );
  return rows.map((row) => ({
    storageState: "active",
    archiveId: null,
    characterId: row.character_id,
    characterName: row.character_name,
    chatId: row.chat_id,
    chatName: row.chat_name,
    messageId: row.message_id,
    position: Number(row.position),
    role: row.role,
    sentTime: row.sent_time === null ? null : Number(row.sent_time),
    senderName: row.sender_name,
    snippet: row.content_text.slice(0, 200),
  }));
}

async function searchColdMessages(
  db: ISqliteExecutor,
  pattern: string,
  limit: number,
): Promise<NodePostgresMessageSearchResult[]> {
  const rows = await queryRows(
    db,
    coldSearchRowSchema,
    `SELECT archive_id, message_id, position, role, sent_time, sender_name, content_text
     FROM cold_messages
     WHERE content_text IS NOT NULL AND LOWER(content_text) LIKE ?
     ORDER BY COALESCE(sent_time, 0) DESC
     LIMIT ?`,
    [pattern, limit],
  );
  return rows.map((row) => ({
    storageState: "cold",
    archiveId: row.archive_id,
    characterId: null,
    characterName: null,
    chatId: null,
    chatName: "",
    messageId: row.message_id,
    position: Number(row.position),
    role: row.role,
    sentTime: row.sent_time === null ? null : Number(row.sent_time),
    senderName: row.sender_name,
    snippet: row.content_text.slice(0, 200),
  }));
}

export async function searchMessages(
  db: ISqliteExecutor,
  rawQuery: string,
  scope: "all" | "active" | "cold" = "all",
  rawLimit = 50,
): Promise<NodePostgresMessageSearchResult[]> {
  const query = rawQuery.trim();
  if (!query) {
    throw new StoragePayloadError("search query must be a non-empty string");
  }
  const limit = Math.min(Math.max(1, Math.floor(Number(rawLimit) || 50)), 500);
  const pattern = `%${query.toLowerCase()}%`;
  const results: NodePostgresMessageSearchResult[] = [];

  if (scope === "all" || scope === "active") {
    results.push(...(await searchActiveMessages(db, pattern, limit)));
  }
  if (scope === "all" || scope === "cold") {
    const remaining = limit - results.length;
    if (remaining > 0) {
      results.push(...(await searchColdMessages(db, pattern, remaining)));
    }
  }
  return results;
}

// ── Branch API ───────────────────────────────────────────────────────────

/**
 * Lists all branches for a chat ordered by creation time and ID.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @returns Ordered branch summaries.
 */
export async function listChatBranches(
  db: ISqliteExecutor,
  chatId: string,
): Promise<SqlChatBranchSummary[]> {
  return db.transaction(async (tx) => {
    await ensureChatBranchGraph(tx, chatId);
    const rows = await queryRows(
      tx,
      branchRowSchema,
      "SELECT * FROM chat_branches WHERE chat_id = ? ORDER BY created_at ASC, id ASC",
      [chatId],
    );
    return rows.map(mapBranch);
  });
}

/**
 * Loads the complete branch graph for a chat.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @returns Full branch graph data.
 */
export async function loadChatBranchGraph(
  db: ISqliteExecutor,
  chatId: string,
): Promise<SqlChatBranchGraphData> {
  const page = await loadChatBranchGraphPage(db, chatId, 0, 100_000);
  return {
    branches: page.branches,
    activeBranchId: page.activeBranchId,
    messages: page.messages,
    links: page.links,
  };
}

/**
 * Loads a paginated slice of the chat branch graph.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @param rawOffset - Zero-based offset.
 * @param rawLimit - Maximum number of linked messages to load.
 * @returns Paginated branch graph data.
 */
export async function loadChatBranchGraphPage(
  db: ISqliteExecutor,
  chatId: string,
  rawOffset: number,
  rawLimit: number,
): Promise<SqlChatBranchGraphPage> {
  const offset = Math.max(0, Math.floor(Number(rawOffset) || 0));
  const limit = Math.max(1, Math.floor(Number(rawLimit) || 256));

  return db.transaction(async (tx) => {
    const activeBranchId = await ensureChatBranchGraph(tx, chatId);
    const branchRows = await queryRows(
      tx,
      branchRowSchema,
      "SELECT * FROM chat_branches WHERE chat_id = ? ORDER BY created_at ASC, id ASC",
      [chatId],
    );
    const countRows = await queryRows(
      tx,
      totalRowSchema,
      "SELECT COUNT(*) AS total FROM message_branch_links WHERE chat_id = ?",
      [chatId],
    );
    const total = Number(countRows[0]?.total ?? 0);

    const rows = await queryRows(
      tx,
      branchGraphMessageRowSchema,
      `SELECT m.id, m.position, m.data_json, l.parent_message_id, l.origin_branch_id
       FROM message_branch_links l
       JOIN messages m ON m.chat_id = l.chat_id AND m.id = l.message_id
       WHERE l.chat_id = ?
       ORDER BY m.position ASC, m.id ASC
       LIMIT ? OFFSET ?`,
      [chatId, limit, offset],
    );

    return {
      branches: branchRows.map(mapBranch),
      activeBranchId: activeBranchId ?? undefined,
      messages: rows.map((r) => parseMessage(r.data_json, r.id)),
      links: rows.map((r) => ({
        messageId: r.id,
        position: Number(r.position),
        ...(r.parent_message_id ? { parentMessageId: r.parent_message_id } : {}),
        originBranchId: r.origin_branch_id,
      })),
      offset,
      total,
      hasMore: offset + rows.length < total,
    };
  });
}

/**
 * Loads messages scoped to a specific branch.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @param branchId - Branch ID.
 * @param options - Optional message limit.
 * @returns Ordered messages on the branch.
 */
export async function loadBranchMessages(
  db: ISqliteExecutor,
  chatId: string,
  branchId: string,
  options?: { messageLimit?: number },
): Promise<Message[]> {
  return db.transaction(async (tx) => {
    await ensureChatBranchGraph(tx, chatId);
    const page = await loadBranchPathPage(tx, chatId, branchId, {
      limit: options?.messageLimit,
    });
    return page.messages;
  });
}

/**
 * Creates a new branch on a chat and activates it atomically.
 *
 * @param db - SQLite executor.
 * @param input - Branch creation parameters.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Created branch summary.
 */
export async function createChatBranch(
  db: ISqliteExecutor,
  input: SqlCreateChatBranchInput,
  onRevision?: (rev: number) => void,
): Promise<SqlChatBranchSummary> {
  return db.transaction(async (tx) => {
    const activeId = await ensureChatBranchGraph(tx, input.chatId);
    const parentBranchId = input.parentBranchId ?? activeId;
    if (!parentBranchId) {
      throw new StoragePayloadError("Chat branch root does not exist");
    }

    const rev = await beginSqliteRevision(tx, "branch:create");
    onRevision?.(rev.storageRevision);
    const forkId = input.forkMessageId ?? null;
    const createdAt = Number.isFinite(Number(input.createdAt))
      ? Math.trunc(Number(input.createdAt))
      : Date.now();

    await tx.execute(
      `INSERT INTO chat_branches (chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [input.chatId, input.id, parentBranchId, forkId, forkId, input.reason, createdAt],
    );
    await tx.execute(
      `INSERT INTO chat_active_branches (chat_id, branch_id) VALUES (?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET branch_id = excluded.branch_id`,
      [input.chatId, input.id],
    );

    return {
      id: input.id,
      chatId: input.chatId,
      parentBranchId,
      ...(forkId ? { forkMessageId: forkId, headMessageId: forkId } : {}),
      reason: input.reason,
      createdAt,
    };
  });
}

/**
 * Sets the active branch pointer for a chat atomically.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @param branchId - Existing branch ID to activate.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function activateChatBranch(
  db: ISqliteExecutor,
  chatId: string,
  branchId: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    await ensureChatBranchGraph(tx, chatId);
    const exists = await queryRows(
      tx,
      idStringRowSchema,
      "SELECT id FROM chat_branches WHERE chat_id = ? AND id = ?",
      [chatId, branchId],
    );
    if (exists.length === 0) {
      throw new StoragePayloadError("Chat branch does not exist");
    }
    const rev = await beginSqliteRevision(tx, "branch:activate");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `INSERT INTO chat_active_branches (chat_id, branch_id) VALUES (?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET branch_id = excluded.branch_id`,
      [chatId, branchId],
    );
  });
}
