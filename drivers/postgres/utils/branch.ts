//TODO Files requiring code review

import { sql, type Kysely, type Transaction } from "kysely";
import { parse } from "valibot";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type {
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchReason,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
  SqlMessagePage,
} from "../../../shared/storage/src/sqlStorage.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { jsonObjectSchema } from "../../common/valueSchema.ts";
import { rebuildMessage } from "../relationalCodec.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../type.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

interface BranchRow {
  id: string;
  chat_id: string;
  parent_branch_id: string | null;
  fork_message_id: string | null;
  head_message_id: string | null;
  reason: SqlChatBranchReason;
  created_at: string | number;
  active_branch_id?: string | null;
}

function mapBranchRow(row: BranchRow): SqlChatBranchSummary {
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

function assertNonEmptyId(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new PostgresPayloadError(`${label} must be a non-empty string`);
  }
  return value;
}

/**
 * Ensures root branch records, linear branch links, and active branch pointers
 * exist for each specified chat that has not yet been initialized.
 *
 * @param trx - Database or transaction handle.
 * @param chatIds - Chat IDs to initialize branch graphs for.
 */
export async function ensureChatBranchGraphs(
  trx: DbOrTrx,
  chatIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(chatIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (ids.length === 0) return;

  await sql`
    INSERT INTO chat.branches
      (chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at)
    SELECT chats.id, chats.id || ':root', NULL, NULL,
           (SELECT id FROM chat.messages WHERE chat_id = chats.id ORDER BY position DESC, id DESC LIMIT 1),
           'root', 0
    FROM chat.chats chats
    WHERE chats.id = ANY(${ids}::text[])
      AND NOT EXISTS (
        SELECT 1 FROM chat.branches existing WHERE existing.chat_id = chats.id
      )
    ON CONFLICT (chat_id, id) DO NOTHING
  `.execute(trx);

  await sql`
    INSERT INTO chat.message_branch_links
      (chat_id, message_id, parent_message_id, origin_branch_id)
    SELECT ordered.chat_id, ordered.id, ordered.parent_message_id, ordered.chat_id || ':root'
    FROM (
      SELECT messages.chat_id, messages.id,
             LAG(messages.id) OVER (PARTITION BY messages.chat_id ORDER BY messages.position, messages.id) AS parent_message_id
      FROM chat.messages messages
      WHERE messages.chat_id = ANY(${ids}::text[])
        AND NOT EXISTS (
          SELECT 1 FROM chat.active_branches active WHERE active.chat_id = messages.chat_id
        )
        AND (SELECT COUNT(*) FROM chat.branches branches WHERE branches.chat_id = messages.chat_id) = 1
        AND EXISTS (
          SELECT 1 FROM chat.branches root
          WHERE root.chat_id = messages.chat_id
            AND root.id = messages.chat_id || ':root'
        )
    ) ordered
    ON CONFLICT (chat_id, message_id) DO NOTHING
  `.execute(trx);

  await sql`
    INSERT INTO chat.active_branches (chat_id, branch_id)
    SELECT chats.id, chats.id || ':root'
    FROM chat.chats chats
    WHERE chats.id = ANY(${ids}::text[])
      AND (SELECT COUNT(*) FROM chat.branches branches WHERE branches.chat_id = chats.id) = 1
      AND EXISTS (
        SELECT 1 FROM chat.branches root
        WHERE root.chat_id = chats.id AND root.id = chats.id || ':root'
      )
    ON CONFLICT (chat_id) DO NOTHING
  `.execute(trx);
}

/**
 * Ensures the branch graph exists for a chat and returns its active branch ID.
 *
 * @param trx - Database or transaction handle.
 * @param chatId - Chat ID to inspect or initialize.
 * @returns Active branch ID, or `null` if the chat does not exist.
 */
export async function ensureChatBranchGraph(
  trx: DbOrTrx,
  chatId: string,
): Promise<string | null> {
  const existing = await trx
    .selectFrom("chat.active_branches")
    .select("branch_id")
    .where("chat_id", "=", chatId)
    .executeTakeFirst();

  if (existing?.branch_id) return existing.branch_id;

  await ensureChatBranchGraphs(trx, [chatId]);

  const created = await trx
    .selectFrom("chat.active_branches")
    .select("branch_id")
    .where("chat_id", "=", chatId)
    .executeTakeFirst();

  return created?.branch_id ?? null;
}

/** One branch head reached by an insert batch. */
type BranchHead = {
  chatId: string;
  branchId: string;
  messageId: string;
  position: number;
};

/** Keeps the deepest inserted message per branch as the new head. */
function collectBranchHeads(
  incoming: readonly { chatId: string; id: string; position: number }[],
  inserted: readonly {
    chat_id: string;
    message_id: string;
    origin_branch_id: string;
  }[],
): Map<string, BranchHead> {
  const positionByKey = new Map<string, number>(
    incoming.map((item) => [`${item.chatId}\0${item.id}`, item.position]),
  );
  const heads = new Map<string, BranchHead>();
  for (const row of inserted) {
    const key = `${row.chat_id}\0${row.origin_branch_id}`;
    const position =
      positionByKey.get(`${row.chat_id}\0${row.message_id}`) ?? 0;
    const prev = heads.get(key);
    if (!prev || position >= prev.position) {
      heads.set(key, {
        chatId: row.chat_id,
        branchId: row.origin_branch_id,
        messageId: row.message_id,
        position,
      });
    }
  }
  return heads;
}

/**
 * Links newly inserted messages to each chat's active branch and advances the
 * active branch head pointer.
 *
 * @param trx - Database or transaction handle.
 * @param incoming - Newly persisted message descriptors.
 */
export async function linkIncomingMessagesToActiveBranches(
  trx: DbOrTrx,
  incoming: readonly { chatId: string; id: string; position: number }[],
): Promise<void> {
  if (incoming.length === 0) return;

  const chatIds = incoming.map((item) => item.chatId);
  const messageIds = incoming.map((item) => item.id);
  const positions = incoming.map((item) => item.position);

  const inserted = await sql<{
    chat_id: string;
    message_id: string;
    origin_branch_id: string;
  }>`
    WITH incoming(chat_id, message_id, position) AS (
      SELECT * FROM UNNEST(${chatIds}::text[], ${messageIds}::text[], ${positions}::integer[])
    ),
    unlinked AS (
      SELECT incoming.*
      FROM incoming
      LEFT JOIN chat.message_branch_links links
        ON links.chat_id = incoming.chat_id AND links.message_id = incoming.message_id
      WHERE links.message_id IS NULL
    ),
    ordered AS (
      SELECT unlinked.*,
             LAG(message_id) OVER (PARTITION BY chat_id ORDER BY position, message_id) AS previous_incoming_id
      FROM unlinked
    )
    INSERT INTO chat.message_branch_links
      (chat_id, message_id, parent_message_id, origin_branch_id)
    SELECT ordered.chat_id,
           ordered.message_id,
           COALESCE(ordered.previous_incoming_id, branch.head_message_id),
           active.branch_id
    FROM ordered
    JOIN chat.active_branches active ON active.chat_id = ordered.chat_id
    JOIN chat.branches branch ON branch.chat_id = active.chat_id AND branch.id = active.branch_id
    ORDER BY ordered.chat_id, ordered.position, ordered.message_id
    ON CONFLICT (chat_id, message_id) DO NOTHING
    RETURNING chat_id, message_id, origin_branch_id
  `.execute(trx);

  if (inserted.rows.length === 0) return;

  const heads = collectBranchHeads(incoming, inserted.rows);
  for (const head of heads.values()) {
    await trx
      .updateTable("chat.branches")
      .set({ head_message_id: head.messageId })
      .where("chat_id", "=", head.chatId)
      .where("id", "=", head.branchId)
      .execute();
  }
}

/**
 * Re-parents children and branch heads before deleting messages from `chat.messages`.
 *
 * @param trx - Database or transaction handle.
 * @param deletions - Per-chat lists of message IDs being deleted.
 */
export async function detachMessagesFromBranchGraph(
  trx: DbOrTrx,
  deletions: readonly { chatId: string; ids: readonly string[] }[],
): Promise<void> {
  for (const deletion of deletions) {
    for (const messageId of deletion.ids) {
      await sql`
        UPDATE chat.message_branch_links child
        SET parent_message_id = (
          SELECT removed.parent_message_id
          FROM chat.message_branch_links removed
          WHERE removed.chat_id = ${deletion.chatId} AND removed.message_id = ${messageId}
        )
        WHERE child.chat_id = ${deletion.chatId} AND child.parent_message_id = ${messageId}
      `.execute(trx);

      await sql`
        UPDATE chat.branches branch
        SET head_message_id = (
          SELECT removed.parent_message_id
          FROM chat.message_branch_links removed
          WHERE removed.chat_id = ${deletion.chatId} AND removed.message_id = ${messageId}
        )
        WHERE branch.chat_id = ${deletion.chatId} AND branch.head_message_id = ${messageId}
      `.execute(trx);

      await trx
        .updateTable("chat.branches")
        .set({ fork_message_id: null })
        .where("chat_id", "=", deletion.chatId)
        .where("fork_message_id", "=", messageId)
        .execute();

      await trx
        .deleteFrom("chat.message_branch_links")
        .where("chat_id", "=", deletion.chatId)
        .where("message_id", "=", messageId)
        .execute();
    }
  }
}

/** Message relation row carrying its chat and message keys. */
type MessageRelationRow = { chat_id: string; message_id: string };

/** Message relation rows loaded for one hydration pass. */
type HydrationRelations = {
  attributes: readonly MessageRelationRow[];
  generations: readonly MessageRelationRow[];
  promptInfos: readonly MessageRelationRow[];
  promptToggles: readonly MessageRelationRow[];
  promptItems: readonly MessageRelationRow[];
};

/** Groups rows by their chat/message key, preserving row order. */
function groupRowsByMessage<T extends MessageRelationRow>(
  rows: readonly T[],
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.chat_id}\0${row.message_id}`;
    const items = grouped.get(key) ?? [];
    items.push(row);
    grouped.set(key, items);
  }
  return grouped;
}

/** Loads generation and prompt rows for a full hydration pass. */
function loadFullMessageRelations(
  trx: DbOrTrx,
  chatIds: readonly string[],
  ids: readonly string[],
) {
  return Promise.all([
    trx
      .selectFrom("chat.message_generation")
      .selectAll()
      .where("chat_id", "in", chatIds)
      .where("message_id", "in", ids)
      .execute(),
    trx
      .selectFrom("chat.message_prompt_info")
      .selectAll()
      .where("chat_id", "in", chatIds)
      .where("message_id", "in", ids)
      .execute(),
    trx
      .selectFrom("chat.message_prompt_toggles")
      .selectAll()
      .where("chat_id", "in", chatIds)
      .where("message_id", "in", ids)
      .orderBy("message_id", "asc")
      .orderBy("position", "asc")
      .execute(),
    trx
      .selectFrom("chat.message_prompt_items")
      .selectAll()
      .where("chat_id", "in", chatIds)
      .where("message_id", "in", ids)
      .orderBy("message_id", "asc")
      .orderBy("position", "asc")
      .execute(),
  ]);
}

/** Loads the relation rows one hydration mode needs. */
async function loadMessageRelations(
  trx: DbOrTrx,
  chatIds: readonly string[],
  ids: readonly string[],
  mode: "full" | "generation" | "graph",
): Promise<HydrationRelations> {
  const empty: HydrationRelations = {
    attributes: [],
    generations: [],
    promptInfos: [],
    promptToggles: [],
    promptItems: [],
  };

  if (mode === "graph") {
    const generations = await trx
      .selectFrom("chat.message_generation")
      .selectAll()
      .where("chat_id", "in", chatIds)
      .where("message_id", "in", ids)
      .execute();
    return { ...empty, generations };
  }

  const attributes = await trx
    .selectFrom("chat.message_attributes")
    .selectAll()
    .where("chat_id", "in", chatIds)
    .where("message_id", "in", ids)
    .orderBy("message_id", "asc")
    .orderBy("key", "asc")
    .execute();

  if (mode === "generation") {
    return { ...empty, attributes };
  }

  const [generations, promptInfos, promptToggles, promptItems] =
    await loadFullMessageRelations(trx, chatIds, ids);
  return { attributes, generations, promptInfos, promptToggles, promptItems };
}

/** Rebuilds message rows with their loaded relation rows. */
function hydrateMessageRows(
  messageRows: readonly JsonObject[],
  relations: HydrationRelations,
): Message[] {
  const attrMap = groupRowsByMessage(relations.attributes);
  const genMap = groupRowsByMessage(relations.generations);
  const promptInfoMap = groupRowsByMessage(relations.promptInfos);
  const promptTogglesMap = groupRowsByMessage(relations.promptToggles);
  const promptItemsMap = groupRowsByMessage(relations.promptItems);

  return messageRows.map((row) => {
    const key = `${row.chat_id}\0${row.id}`;
    return parse(
      jsonObjectSchema<Message>(),
      rebuildMessage(row, {
        attributes: attrMap.get(key),
        generation: genMap.get(key),
        promptInfo: promptInfoMap.get(key),
        promptToggles: promptTogglesMap.get(key),
        promptItems: promptItemsMap.get(key),
      }),
    );
  });
}

async function hydrateMessagesForChats(
  trx: DbOrTrx,
  chatIds: readonly string[],
  messageRows: readonly JsonObject[],
  mode: "full" | "generation" | "graph" = "full",
): Promise<Message[]> {
  const ids = messageRows.map((row) => String(row.id));
  if (ids.length === 0 || chatIds.length === 0) return [];

  const relations = await loadMessageRelations(trx, chatIds, ids, mode);
  return hydrateMessageRows(messageRows, relations);
}

async function hydrateMessages(
  trx: DbOrTrx,
  chatId: string,
  messageRows: readonly JsonObject[],
  mode: "full" | "generation" | "graph" = "full",
): Promise<Message[]> {
  return hydrateMessagesForChats(trx, [chatId], messageRows, mode);
}

/**
 * Loads ordered active-branch messages for multiple chats in one batched pass.
 * 여러 채팅의 활성 브랜치 메시지를 단일 배치 조회로 순서대로 불러옵니다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들입니다.
 * @param chatIds - Chat IDs to load active-branch messages for. 활성 브랜치 메시지를 조회할 채팅 ID 목록입니다.
 * @param mode - Hydration mode for returned messages. 반환할 메시지의 하이드레이션 모드입니다.
 * @returns Record mapping each requested chat ID to its ordered active-branch messages. 요청한 각 채팅 ID별 활성 브랜치 메시지 배열 맵입니다.
 */
export async function loadActiveBranchMessagesMany(
  trx: DbOrTrx,
  chatIds: readonly string[],
  mode: "full" | "generation" | "graph" = "full",
): Promise<Record<string, Message[]>> {
  const uniqueIds = [
    ...new Set(chatIds.filter((id) => typeof id === "string" && id.trim().length > 0)),
  ];
  const result: Record<string, Message[]> = {};
  for (const id of uniqueIds) {
    result[id] = [];
  }
  if (uniqueIds.length === 0) return result;

  await ensureChatBranchGraphs(trx, uniqueIds);

  const messagesResult = await sql<JsonObject>`
    WITH RECURSIVE branch_path(chat_id, message_id, depth) AS (
      SELECT active.chat_id, branches.head_message_id, 0
      FROM chat.active_branches active
      JOIN chat.branches branches
        ON branches.chat_id = active.chat_id AND branches.id = active.branch_id
      WHERE active.chat_id = ANY(${uniqueIds}::text[])
        AND branches.head_message_id IS NOT NULL
      UNION ALL
      SELECT path.chat_id, links.parent_message_id, path.depth + 1
      FROM branch_path path
      JOIN chat.message_branch_links links
        ON links.chat_id = path.chat_id AND links.message_id = path.message_id
      WHERE links.parent_message_id IS NOT NULL
    )
    SELECT messages.*, branch_path.depth
    FROM branch_path
    JOIN chat.messages messages
      ON messages.chat_id = branch_path.chat_id AND messages.id = branch_path.message_id
    ORDER BY messages.chat_id ASC, branch_path.depth DESC
  `.execute(trx);

  if (messagesResult.rows.length === 0) return result;

  const activeChatIds = [
    ...new Set(messagesResult.rows.map((row) => String(row.chat_id))),
  ];
  const hydrated = await hydrateMessagesForChats(
    trx,
    activeChatIds,
    messagesResult.rows,
    mode,
  );
  for (let i = 0; i < messagesResult.rows.length; i++) {
    const cid = String(messagesResult.rows[i].chat_id);
    result[cid].push(hydrated[i]);
  }
  return result;
}

/** Window bounds of one branch message page. */
function branchPageWindow(
  total: number,
  options: { before?: number; limit?: number },
): { offset: number; pageSize: number } {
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
  return { offset, pageSize };
}

/**
 * Loads a paged slice of messages along a branch path from root to head.
 *
 * @param trx - Database or transaction handle.
 * @param chatId - Chat ID.
 * @param branchId - Target branch ID.
 * @param options - Optional pagination (`before`, `limit`) and hydration `mode`.
 * @returns Message page along the requested branch.
 */
export async function loadBranchPage(
  trx: DbOrTrx,
  chatId: string,
  branchId: string,
  options: {
    before?: number;
    limit?: number;
    mode?: "full" | "generation" | "graph";
  } = {},
): Promise<SqlMessagePage> {
  const countResult = await sql<{ total: string }>`
    WITH RECURSIVE branch_path(message_id) AS (
      SELECT head_message_id FROM chat.branches WHERE chat_id = ${chatId} AND id = ${branchId}
      UNION ALL
      SELECT links.parent_message_id
      FROM branch_path path
      JOIN chat.message_branch_links links
        ON links.chat_id = ${chatId} AND links.message_id = path.message_id
      WHERE links.parent_message_id IS NOT NULL
    )
    SELECT COUNT(message_id)::bigint AS total FROM branch_path
  `.execute(trx);

  const total = Number(countResult.rows[0]?.total ?? 0);
  const { offset, pageSize } = branchPageWindow(total, options);

  if (pageSize === 0) {
    return { messages: [], offset, total, hasMore: offset > 0 };
  }

  const messagesResult = await sql<JsonObject>`
    WITH RECURSIVE branch_path(message_id, depth) AS (
      SELECT head_message_id, 0 FROM chat.branches WHERE chat_id = ${chatId} AND id = ${branchId}
      UNION ALL
      SELECT links.parent_message_id, path.depth + 1
      FROM branch_path path
      JOIN chat.message_branch_links links
        ON links.chat_id = ${chatId} AND links.message_id = path.message_id
      WHERE links.parent_message_id IS NOT NULL
    )
    SELECT messages.*, branch_path.depth
    FROM branch_path
    JOIN chat.messages messages
      ON messages.chat_id = ${chatId} AND messages.id = branch_path.message_id
    ORDER BY branch_path.depth DESC
    OFFSET ${offset} LIMIT ${pageSize}
  `.execute(trx);

  const messages = await hydrateMessages(
    trx,
    chatId,
    messagesResult.rows,
    options.mode ?? "full",
  );
  return { messages, offset, total, hasMore: offset > 0 };
}

/**
 * Lists all branches belonging to a chat ordered by creation time and ID.
 *
 * @param db - Kysely database instance.
 * @param chatId - Chat ID.
 * @returns Ordered branch summaries.
 */
export async function listChatBranches(
  db: Kysely<PostgresDatabase>,
  chatId: string,
): Promise<SqlChatBranchSummary[]> {
  assertNonEmptyId(chatId, "chatId");
  return db.transaction().execute(async (trx) => {
    await ensureChatBranchGraph(trx, chatId);
    const rows = await trx
      .selectFrom("chat.branches")
      .select([
        "id",
        "chat_id",
        "parent_branch_id",
        "fork_message_id",
        "head_message_id",
        "reason",
        "created_at",
      ])
      .where("chat_id", "=", chatId)
      .orderBy("created_at", "asc")
      .orderBy("id", "asc")
      .execute();

    return rows.map((row) => mapBranchRow(row));
  });
}

/** Branch rows of one chat joined with its active branch pointer. */
async function loadBranchRowsWithActive(trx: DbOrTrx, chatId: string) {
  return trx
    .selectFrom("chat.branches as branch")
    .leftJoin("chat.active_branches as active", "active.chat_id", "branch.chat_id")
    .select([
      "branch.id",
      "branch.chat_id",
      "branch.parent_branch_id",
      "branch.fork_message_id",
      "branch.head_message_id",
      "branch.reason",
      "branch.created_at",
      "active.branch_id as active_branch_id",
    ])
    .where("branch.chat_id", "=", chatId)
    .orderBy("branch.created_at", "asc")
    .orderBy("branch.id", "asc")
    .execute();
}

/** Link summaries for branch-linked message rows. */
function mapBranchLinks(rows: readonly JsonObject[]) {
  return rows.map((row) => ({
    messageId: String(row.id),
    position: Number(row.position) || 0,
    ...(row.parent_message_id
      ? { parentMessageId: String(row.parent_message_id) }
      : {}),
    originBranchId: String(row.origin_branch_id),
  }));
}

/**
 * Loads the complete branch graph (branches, active branch ID, messages, links) for a chat.
 *
 * @param db - Kysely database instance.
 * @param chatId - Chat ID.
 * @returns Full chat branch graph data.
 */
export async function loadChatBranchGraph(
  db: Kysely<PostgresDatabase>,
  chatId: string,
): Promise<SqlChatBranchGraphData> {
  assertNonEmptyId(chatId, "chatId");
  return db.transaction().execute(async (trx) => {
    await ensureChatBranchGraph(trx, chatId);

    const branchRows = await loadBranchRowsWithActive(trx, chatId);

    const graphResult = await sql<JsonObject>`
      SELECT messages.*, links.parent_message_id, links.origin_branch_id
      FROM chat.message_branch_links links
      JOIN chat.messages messages
        ON messages.chat_id = links.chat_id AND messages.id = links.message_id
      WHERE links.chat_id = ${chatId}
      ORDER BY messages.position ASC, messages.id ASC
    `.execute(trx);

    const messages = await hydrateMessages(trx, chatId, graphResult.rows, "graph");

    return {
      branches: branchRows.map((row) => mapBranchRow(row)),
      activeBranchId: branchRows[0]?.active_branch_id ?? undefined,
      messages,
      links: mapBranchLinks(graphResult.rows),
    };
  });
}

/**
 * Loads a paginated slice of the chat branch graph.
 *
 * @param db - Kysely database instance.
 * @param chatId - Chat ID.
 * @param rawOffset - Zero-based offset into branch-linked messages.
 * @param rawLimit - Maximum number of linked messages to load (capped at 1000).
 * @returns Paginated branch graph data.
 */
export async function loadChatBranchGraphPage(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  rawOffset: number,
  rawLimit: number,
): Promise<SqlChatBranchGraphPage> {
  assertNonEmptyId(chatId, "chatId");
  const offset = Math.max(0, Math.floor(Number(rawOffset) || 0));
  const limit = Math.min(1000, Math.max(1, Math.floor(Number(rawLimit) || 256)));

  return db.transaction().execute(async (trx) => {
    await ensureChatBranchGraph(trx, chatId);

    const branchRows = await loadBranchRowsWithActive(trx, chatId);

    const countRow = await trx
      .selectFrom("chat.message_branch_links")
      .select((eb) => eb.fn.countAll<string>().as("total"))
      .where("chat_id", "=", chatId)
      .executeTakeFirstOrThrow();
    const total = Number(countRow.total);

    const rowsResult = await sql<JsonObject>`
      SELECT messages.*, links.parent_message_id, links.origin_branch_id
      FROM chat.message_branch_links links
      JOIN chat.messages messages
        ON messages.chat_id = links.chat_id AND messages.id = links.message_id
      WHERE links.chat_id = ${chatId}
      ORDER BY messages.position ASC, messages.id ASC
      OFFSET ${offset} LIMIT ${limit}
    `.execute(trx);

    const messages = await hydrateMessages(trx, chatId, rowsResult.rows, "full");

    return {
      branches: branchRows.map((row) => mapBranchRow(row)),
      activeBranchId: branchRows[0]?.active_branch_id ?? undefined,
      messages,
      links: mapBranchLinks(rowsResult.rows),
      offset,
      total,
      hasMore: offset + rowsResult.rows.length < total,
    };
  });
}

/**
 * Loads messages scoped to a specific branch.
 *
 * @param db - Kysely database instance.
 * @param chatId - Chat ID.
 * @param branchId - Branch ID to read messages from.
 * @param options - Optional message limit and hydration mode.
 * @returns Ordered messages along the specified branch.
 */
export async function loadBranchMessages(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  branchId: string,
  options?: {
    messageLimit?: number;
    mode?: "full" | "generation" | "graph";
  },
): Promise<Message[]> {
  assertNonEmptyId(chatId, "chatId");
  assertNonEmptyId(branchId, "branchId");

  return db.transaction().execute(async (trx) => {
    await ensureChatBranchGraph(trx, chatId);
    const page = await loadBranchPage(trx, chatId, branchId, {
      limit: options?.messageLimit,
      mode: options?.mode,
    });
    return page.messages;
  });
}

/** Validated fields of one chat branch creation request. */
type ChatBranchCreateRequest = {
  chatId: string;
  branchId: string;
  parentBranchId: string | undefined;
  forkMessageId: string | undefined;
  reason: SqlChatBranchReason;
  createdAt: number;
};

/** Validates and normalizes one chat branch creation request. */
function normalizeBranchCreateInput(
  input: SqlCreateChatBranchInput,
): ChatBranchCreateRequest {
  const chatId = assertNonEmptyId(input.chatId, "chatId");
  const branchId = assertNonEmptyId(input.id, "branchId");
  if (input.parentBranchId !== undefined) {
    assertNonEmptyId(input.parentBranchId, "parentBranchId");
  }
  if (input.forkMessageId !== undefined) {
    assertNonEmptyId(input.forkMessageId, "forkMessageId");
  }
  if (!["manual", "reroll"].includes(input.reason)) {
    throw new PostgresPayloadError("Invalid chat branch reason");
  }
  const createdAt = Number.isFinite(Number(input.createdAt))
    ? Math.trunc(Number(input.createdAt))
    : Date.now();
  return {
    chatId,
    branchId,
    parentBranchId: input.parentBranchId,
    forkMessageId: input.forkMessageId,
    reason: input.reason,
    createdAt,
  };
}

/** Resolves the parent branch to fork from, checking that it exists. */
async function resolveParentBranchId(
  trx: DbOrTrx,
  chatId: string,
  requestedParentBranchId: string | undefined,
): Promise<string> {
  const active = await trx
    .selectFrom("chat.active_branches")
    .select("branch_id")
    .where("chat_id", "=", chatId)
    .executeTakeFirst();

  const parentBranchId = requestedParentBranchId ?? active?.branch_id;
  if (!parentBranchId) {
    throw new PostgresPayloadError("Chat branch root does not exist");
  }

  const parentExists = await trx
    .selectFrom("chat.branches")
    .select("id")
    .where("chat_id", "=", chatId)
    .where("id", "=", parentBranchId)
    .executeTakeFirst();
  if (!parentExists) {
    throw new PostgresPayloadError("Parent chat branch does not exist");
  }
  return parentBranchId;
}

/** Inserts the new branch row and activates it. */
async function insertChatBranch(
  trx: DbOrTrx,
  request: ChatBranchCreateRequest,
  parentBranchId: string,
) {
  const forkMessageId = request.forkMessageId ?? null;
  const inserted = await trx
    .insertInto("chat.branches")
    .values({
      chat_id: request.chatId,
      id: request.branchId,
      parent_branch_id: parentBranchId,
      fork_message_id: forkMessageId,
      head_message_id: forkMessageId,
      reason: request.reason,
      created_at: request.createdAt,
    })
    .returning([
      "id",
      "chat_id",
      "parent_branch_id",
      "fork_message_id",
      "head_message_id",
      "reason",
      "created_at",
    ])
    .executeTakeFirstOrThrow();

  await trx
    .insertInto("chat.active_branches")
    .values({ chat_id: request.chatId, branch_id: request.branchId })
    .onConflict((oc) =>
      oc.column("chat_id").doUpdateSet({ branch_id: request.branchId }),
    )
    .execute();

  return mapBranchRow(inserted);
}

/**
 * Creates a new branch on a chat and activates it atomically.
 *
 * @param db - Kysely database instance.
 * @param input - Branch creation parameters.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Summary of the newly created branch.
 */
export async function createChatBranch(
  db: Kysely<PostgresDatabase>,
  input: SqlCreateChatBranchInput,
  onRevision?: (rev: number) => void,
): Promise<SqlChatBranchSummary> {
  const request = normalizeBranchCreateInput(input);

  return db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    await ensureChatBranchGraph(trx, request.chatId);

    const parentBranchId = await resolveParentBranchId(
      trx,
      request.chatId,
      request.parentBranchId,
    );

    const rev = await beginRevision(trx, "branch:create");
    onRevision?.(rev);

    return insertChatBranch(trx, request, parentBranchId);
  });
}

/**
 * Sets the active branch pointer for a chat.
 *
 * @param db - Kysely database instance.
 * @param chatId - Chat ID.
 * @param branchId - Existing branch ID to activate.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function activateChatBranch(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  branchId: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  assertNonEmptyId(chatId, "chatId");
  assertNonEmptyId(branchId, "branchId");

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    await ensureChatBranchGraph(trx, chatId);

    const exists = await trx
      .selectFrom("chat.branches")
      .select("id")
      .where("chat_id", "=", chatId)
      .where("id", "=", branchId)
      .executeTakeFirst();
    if (!exists) {
      throw new PostgresPayloadError("Chat branch does not exist");
    }

    const rev = await beginRevision(trx, "branch:activate");
    onRevision?.(rev);

    await trx
      .insertInto("chat.active_branches")
      .values({ chat_id: chatId, branch_id: branchId })
      .onConflict((oc) =>
        oc.column("chat_id").doUpdateSet({ branch_id: branchId }),
      )
      .execute();
  });
}
