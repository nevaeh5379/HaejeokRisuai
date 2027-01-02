//TODO Files requiring code review

import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type { MessagesTable } from "../../../shared/protocol/tables/chat.ts";
import type {
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchReason,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
  SqlMessagePage,
} from "../../../shared/storage/src/sqlStorage.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { messageSchema } from "../../common/domainSchemas.ts";
import type {
  MessageAttributeRow,
  MessageGenerationRow,
  MessagePromptInfoRow,
  MessagePromptItemRow,
  MessagePromptToggleRow,
} from "../../common/relationalRows.ts";
import { rebuildMessage } from "../codecs/relationalCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { appendAll } from "../kysely/commonHelpers.ts";
import { chunkIds } from "../kysely/schemaMetadata.ts";
import {
  ensureChatBranchGraph,
  ensureChatBranchGraphs,
} from "./branchLinking.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

export {
  detachMessagesFromBranchGraph,
  ensureChatBranchGraph,
  ensureChatBranchGraphs,
  linkIncomingMessagesToActiveBranches,
} from "./branchLinking.ts";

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

function assertNonEmptyId(value: string, label: string): string {
  if (value.trim().length === 0) {
    throw new PostgresPayloadError(`${label} must be a non-empty string`);
  }
  return value;
}

/** Message relation row carrying its chat and message keys. 채팅·메시지 키를 가진 메시지 관계 행. */
type MessageRelationRow = { chat_id: string; message_id: string };

/** Message relation rows loaded for one hydration pass. 단일 하이드레이션용으로 로드한 메시지 관계 행. */
type HydrationRelations = {
  attributes: readonly MessageAttributeRow[];
  generations: readonly MessageGenerationRow[];
  promptInfos: readonly MessagePromptInfoRow[];
  promptToggles: readonly MessagePromptToggleRow[];
  promptItems: readonly MessagePromptItemRow[];
};

/** Groups rows by chat/message key, preserving row order. 행 순서를 유지하며 채팅·메시지 키별로 묶는다. */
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

/**
 * Splits chat/message ID arrays so combined `IN (...)` predicates stay below SQLite's bind limit.
 * 결합된 `IN (...)` 조건절이 SQLite 바인드 제한을 넘지 않도록 채팅·메시지 ID 배열을 분할한다.
 *
 * @param chatIds - Chat ID list. 채팅 ID 목록.
 * @param ids - Message ID list. 메시지 ID 목록.
 * @param run - Callback invoked with each bounded `(chatChunk, idChunk)` pair. 제한된 청크 쌍을 받는 콜백.
 */
async function forEachBoundedMessageKeyChunk(
  chatIds: readonly string[],
  ids: readonly string[],
  run: (chatChunk: readonly string[], idChunk: readonly string[]) => Promise<void>,
): Promise<void> {
  const uniqueChatIds = [...new Set(chatIds)];
  const uniqueIds = [...new Set(ids)];
  const chatChunkSize = 400;
  for (let ci = 0; ci < uniqueChatIds.length; ci += chatChunkSize) {
    const chatChunk = uniqueChatIds.slice(ci, ci + chatChunkSize);
    const idChunkSize = Math.max(1, 900 - chatChunk.length);
    for (let ii = 0; ii < uniqueIds.length; ii += idChunkSize) {
      const idChunk = uniqueIds.slice(ii, ii + idChunkSize);
      await run(chatChunk, idChunk);
    }
  }
}

/** Loads generation and prompt rows for full hydration. 전체 하이드레이션용 생성·프롬프트 행을 로드한다. */
async function loadFullMessageRelations(
  trx: DbOrTrx,
  chatIds: readonly string[],
  ids: readonly string[],
) {
  const generations: MessageGenerationRow[] = [];
  const promptInfos: MessagePromptInfoRow[] = [];
  const promptToggles: MessagePromptToggleRow[] = [];
  const promptItems: MessagePromptItemRow[] = [];

  await forEachBoundedMessageKeyChunk(chatIds, ids, async (chatChunk, idChunk) => {
    const [gens, infos, toggles, items] = await Promise.all([
      trx
        .selectFrom("chat.message_generation")
        .selectAll()
        .where("chat_id", "in", chatChunk)
        .where("message_id", "in", idChunk)
        .execute(),
      trx
        .selectFrom("chat.message_prompt_info")
        .selectAll()
        .where("chat_id", "in", chatChunk)
        .where("message_id", "in", idChunk)
        .execute(),
      trx
        .selectFrom("chat.message_prompt_toggles")
        .selectAll()
        .where("chat_id", "in", chatChunk)
        .where("message_id", "in", idChunk)
        .orderBy("message_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("chat.message_prompt_items")
        .selectAll()
        .where("chat_id", "in", chatChunk)
        .where("message_id", "in", idChunk)
        .orderBy("message_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ]);
    appendAll(generations, gens);
    appendAll(promptInfos, infos);
    appendAll(promptToggles, toggles);
    appendAll(promptItems, items);
  });

  return [generations, promptInfos, promptToggles, promptItems] as const;
}

/** Loads the relation rows needed by a hydration mode. 하이드레이션 모드에 필요한 관계 행을 로드한다. */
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
    const generations: MessageGenerationRow[] = [];
    const attributes: MessageAttributeRow[] = [];
    await forEachBoundedMessageKeyChunk(chatIds, ids, async (chatChunk, idChunk) => {
      const [genPart, attrPart] = await Promise.all([
        trx
          .selectFrom("chat.message_generation")
          .selectAll()
          .where("chat_id", "in", chatChunk)
          .where("message_id", "in", idChunk)
          .execute(),
        trx
          .selectFrom("chat.message_attributes")
          .selectAll()
          .where("chat_id", "in", chatChunk)
          .where("message_id", "in", idChunk)
          .where("key", "=", "generationInfo.contextBreakdown")
          .execute(),
      ]);
      appendAll(generations, genPart);
      appendAll(attributes, attrPart);
    });
    return { ...empty, attributes, generations };
  }

  const attributes: MessageAttributeRow[] = [];
  await forEachBoundedMessageKeyChunk(chatIds, ids, async (chatChunk, idChunk) => {
    const part = await trx
      .selectFrom("chat.message_attributes")
      .selectAll()
      .where("chat_id", "in", chatChunk)
      .where("message_id", "in", idChunk)
      .where("key", "in", ["illustrations", "generationInfo.contextBreakdown"])
      .orderBy("message_id", "asc")
      .orderBy("key", "asc")
      .execute();
    appendAll(attributes, part);
  });

  if (mode === "generation") {
    return { ...empty, attributes };
  }

  const [generations, promptInfos, promptToggles, promptItems] =
    await loadFullMessageRelations(trx, chatIds, ids);
  return { attributes, generations, promptInfos, promptToggles, promptItems };
}

/** Message row selected along a branch path. 브랜치 경로에서 조회한 메시지 행. */
type BranchMessageRow = Selectable<MessagesTable> & { depth?: number };

/** Message row joined with branch-link metadata. 브랜치 링크 메타데이터와 조인한 메시지 행. */
type BranchGraphMessageRow = Selectable<MessagesTable> & {
  parent_message_id: string | null;
  origin_branch_id: string;
};

/** Rebuilds message rows with their loaded relation rows. 로드된 관계 행으로 메시지 행을 재구성한다. */
function hydrateMessageRows(
  messageRows: readonly BranchMessageRow[],
  relations: HydrationRelations,
): Message[] {
  const attrMap = groupRowsByMessage(relations.attributes);
  const genMap = groupRowsByMessage(relations.generations);
  const promptInfoMap = groupRowsByMessage(relations.promptInfos);
  const promptTogglesMap = groupRowsByMessage(relations.promptToggles);
  const promptItemsMap = groupRowsByMessage(relations.promptItems);

  return messageRows.map((row) => {
    const key = `${row.chat_id}\0${row.id}`;
    return messageSchema.parse(
      rebuildMessage(row, {
        attributes: attrMap.get(key),
        generation: genMap.get(key)?.[0],
        promptInfo: promptInfoMap.get(key)?.[0],
        promptToggles: promptTogglesMap.get(key),
        promptItems: promptItemsMap.get(key),
      }),
    );
  });
}

async function hydrateMessagesForChats(
  trx: DbOrTrx,
  chatIds: readonly string[],
  messageRows: readonly BranchMessageRow[],
  mode: "full" | "generation" | "graph" = "full",
): Promise<Message[]> {
  const ids = messageRows.map((row) => row.id);
  if (ids.length === 0 || chatIds.length === 0) return [];

  const relations = await loadMessageRelations(trx, chatIds, ids, mode);
  return hydrateMessageRows(messageRows, relations);
}

async function hydrateMessages(
  trx: DbOrTrx,
  chatId: string,
  messageRows: readonly BranchMessageRow[],
  mode: "full" | "generation" | "graph" = "full",
): Promise<Message[]> {
  return hydrateMessagesForChats(trx, [chatId], messageRows, mode);
}

/**
 * Loads ordered active-branch messages for multiple chats in one batched pass.
 * 여러 채팅의 활성 브랜치 메시지를 단일 배치 조회로 순서대로 불러온다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param chatIds - Chat IDs to load. 조회할 채팅 ID 목록.
 * @param mode - Hydration mode. 하이드레이션 모드.
 * @returns Record mapping each chat ID to its ordered active-branch messages. 채팅 ID별 활성 브랜치 메시지 배열 맵.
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

  const rows: BranchMessageRow[] = [];
  for (const chunk of chunkIds(uniqueIds, "sqlite")) {
    const idList = sql.join(
      chunk.map((id) => sql`${id}`),
      sql`, `,
    );
    const messagesResult = await sql<BranchMessageRow>`
      WITH RECURSIVE branch_path(chat_id, message_id, depth) AS (
        SELECT active.chat_id, branches.head_message_id, 0
        FROM chat__active_branches active
        JOIN chat__branches branches
          ON branches.chat_id = active.chat_id AND branches.id = active.branch_id
        WHERE active.chat_id IN (${idList})
          AND branches.head_message_id IS NOT NULL
        UNION ALL
        SELECT path.chat_id, links.parent_message_id, path.depth + 1
        FROM branch_path path
        JOIN chat__message_branch_links links
          ON links.chat_id = path.chat_id AND links.message_id = path.message_id
        WHERE links.parent_message_id IS NOT NULL
      )
      SELECT messages.*, branch_path.depth
      FROM branch_path
      JOIN chat__messages messages
        ON messages.chat_id = branch_path.chat_id AND messages.id = branch_path.message_id
      ORDER BY messages.chat_id ASC, branch_path.depth DESC
    `.execute(trx);
    appendAll(rows, messagesResult.rows);
  }

  if (rows.length === 0) return result;

  const activeChatIds = [...new Set(rows.map((row) => row.chat_id))];
  const hydrated = await hydrateMessagesForChats(
    trx,
    activeChatIds,
    rows,
    mode,
  );
  for (let i = 0; i < rows.length; i++) {
    const cid = rows[i].chat_id;
    result[cid].push(hydrated[i]);
  }
  return result;
}

/** Window bounds of a branch message page. 브랜치 메시지 페이지의 범위. */
function branchPageWindow(
  total: number,
  options: { before?: number; limit?: number },
): { offset: number; pageSize: number } {
  const end =
    options.before === undefined
      ? total
      : Math.max(0, Math.min(total, Math.floor(options.before || 0)));
  const requestedLimit =
    options.limit === undefined
      ? end
      : Math.max(1, Math.floor(options.limit || 1));
  const offset = Math.max(0, end - requestedLimit);
  const pageSize = Math.max(0, end - offset);
  return { offset, pageSize };
}

/**
 * Loads a paged slice of messages along a branch path from root to head.
 * 루트에서 헤드까지의 브랜치 경로에서 메시지 페이지를 로드한다.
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
  const countResult = await sql<{ total: number | string }>`
    WITH RECURSIVE branch_path(message_id) AS (
      SELECT head_message_id FROM chat__branches WHERE chat_id = ${chatId} AND id = ${branchId}
      UNION ALL
      SELECT links.parent_message_id
      FROM branch_path path
      JOIN chat__message_branch_links links
        ON links.chat_id = ${chatId} AND links.message_id = path.message_id
      WHERE links.parent_message_id IS NOT NULL
    )
    SELECT COUNT(message_id) AS total FROM branch_path
  `.execute(trx);

  const total = Number(countResult.rows[0]?.total ?? 0);
  const { offset, pageSize } = branchPageWindow(total, options);

  if (pageSize === 0) {
    return { messages: [], offset, total, hasMore: offset > 0 };
  }

  const messagesResult = await sql<BranchMessageRow>`
    WITH RECURSIVE branch_path(message_id, depth) AS (
      SELECT head_message_id, 0 FROM chat__branches WHERE chat_id = ${chatId} AND id = ${branchId}
      UNION ALL
      SELECT links.parent_message_id, path.depth + 1
      FROM branch_path path
      JOIN chat__message_branch_links links
        ON links.chat_id = ${chatId} AND links.message_id = path.message_id
      WHERE links.parent_message_id IS NOT NULL
    )
    SELECT messages.*, branch_path.depth
    FROM branch_path
    JOIN chat__messages messages
      ON messages.chat_id = ${chatId} AND messages.id = branch_path.message_id
    ORDER BY branch_path.depth DESC
    LIMIT ${pageSize} OFFSET ${offset}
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
 * Lists all branches of a chat ordered by creation time and ID.
 * 생성 시간·ID 순으로 채팅의 모든 브랜치를 조회한다.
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

/** Branch rows of a chat joined with its active branch pointer. 활성 브랜치 포인터와 조인한 채팅 브랜치 행. */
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

/** Link summaries for branch-linked message rows. 브랜치 연결 메시지 행의 링크 요약. */
function mapBranchLinks(rows: readonly BranchGraphMessageRow[]) {
  return rows.map((row) => ({
    messageId: row.id,
    position: row.position || 0,
    ...(row.parent_message_id
      ? { parentMessageId: row.parent_message_id }
      : {}),
    originBranchId: row.origin_branch_id,
  }));
}

/**
 * Lists ordered active-branch message IDs for a chat without hydrating payloads.
 * 페이로드를 하이드레이션하지 않고 채팅의 활성 브랜치 메시지 ID 목록을 순서대로 조회한다.
 */
export async function loadActiveBranchMessageIds(
  trx: DbOrTrx,
  chatId: string,
): Promise<string[]> {
  const branchId = await ensureChatBranchGraph(trx, chatId);
  if (!branchId) return [];
  const result = await sql<{ id: string }>`
    WITH RECURSIVE branch_path(message_id, depth) AS (
      SELECT head_message_id, 0 FROM chat__branches WHERE chat_id = ${chatId} AND id = ${branchId}
      UNION ALL
      SELECT links.parent_message_id, path.depth + 1
      FROM branch_path path
      JOIN chat__message_branch_links links
        ON links.chat_id = ${chatId} AND links.message_id = path.message_id
      WHERE links.parent_message_id IS NOT NULL
    )
    SELECT message_id AS id
    FROM branch_path
    WHERE message_id IS NOT NULL
    ORDER BY depth DESC
  `.execute(trx);
  return result.rows.map((row) => row.id);
}

/**
 * Loads the complete branch graph (branches, active branch ID, messages, links) for a chat.
 * 채팅의 전체 브랜치 그래프(브랜치·활성 ID·메시지·링크)를 로드한다.
 */
export async function loadChatBranchGraph(
  db: Kysely<PostgresDatabase>,
  chatId: string,
): Promise<SqlChatBranchGraphData> {
  assertNonEmptyId(chatId, "chatId");
  return db.transaction().execute(async (trx) => {
    await ensureChatBranchGraph(trx, chatId);

    const branchRows = await loadBranchRowsWithActive(trx, chatId);

    const graphResult = await sql<BranchGraphMessageRow>`
      SELECT messages.*, links.parent_message_id, links.origin_branch_id
      FROM chat__message_branch_links links
      JOIN chat__messages messages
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
 * Loads a paginated slice of the chat branch graph (`rawLimit` capped at 1000).
 * 채팅 브랜치 그래프의 페이지 구간을 로드한다(`rawLimit` 최대 1000).
 */
export async function loadChatBranchGraphPage(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  rawOffset: number,
  rawLimit: number,
): Promise<SqlChatBranchGraphPage> {
  assertNonEmptyId(chatId, "chatId");
  const offset = Math.max(0, Math.floor(rawOffset || 0));
  const limit = Math.min(1000, Math.max(1, Math.floor(rawLimit || 256)));

  return db.transaction().execute(async (trx) => {
    await ensureChatBranchGraph(trx, chatId);

    const branchRows = await loadBranchRowsWithActive(trx, chatId);

    const countRow = await trx
      .selectFrom("chat.message_branch_links")
      .select((eb) => eb.fn.countAll<string>().as("total"))
      .where("chat_id", "=", chatId)
      .executeTakeFirstOrThrow();
    const total = Number(countRow.total);

    const rowsResult = await sql<BranchGraphMessageRow>`
      SELECT messages.*, links.parent_message_id, links.origin_branch_id
      FROM chat__message_branch_links links
      JOIN chat__messages messages
        ON messages.chat_id = links.chat_id AND messages.id = links.message_id
      WHERE links.chat_id = ${chatId}
      ORDER BY messages.position ASC, messages.id ASC
      LIMIT ${limit} OFFSET ${offset}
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
 * 지정한 브랜치의 메시지를 로드한다.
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

/** Validated fields of a branch creation request. 검증된 브랜치 생성 요청 필드. */
type ChatBranchCreateRequest = {
  chatId: string;
  branchId: string;
  parentBranchId: string | undefined;
  forkMessageId: string | undefined;
  reason: SqlChatBranchReason;
  createdAt: number;
};

/** Validates and normalizes a branch creation request. 브랜치 생성 요청을 검증·정규화한다. */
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
  const createdAt = Number.isFinite(input.createdAt)
    ? Math.trunc(input.createdAt)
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

/** Resolves the parent branch to fork from and verifies it exists. 분기할 부모 브랜치를 찾고 존재를 확인한다. */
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

/** Inserts the new branch row and activates it. 새 브랜치 행을 삽입하고 활성화한다. */
async function insertChatBranch(
  trx: DbOrTrx,
  request: ChatBranchCreateRequest,
  parentBranchId: string,
) {
  const forkMessageId = request.forkMessageId ?? null;
  const row: BranchRow = {
    id: request.branchId,
    chat_id: request.chatId,
    parent_branch_id: parentBranchId,
    fork_message_id: forkMessageId,
    head_message_id: forkMessageId,
    reason: request.reason,
    created_at: request.createdAt,
  };
  await trx
    .insertInto("chat.branches")
    .values({
      chat_id: row.chat_id,
      id: row.id,
      parent_branch_id: row.parent_branch_id,
      fork_message_id: row.fork_message_id,
      head_message_id: row.head_message_id,
      reason: row.reason,
      created_at: request.createdAt,
    })
    .execute();

  await trx
    .insertInto("chat.active_branches")
    .values({ chat_id: request.chatId, branch_id: request.branchId })
    .onConflict((oc) =>
      oc.column("chat_id").doUpdateSet({ branch_id: request.branchId }),
    )
    .execute();

  return mapBranchRow(row);
}

/**
 * Creates a new branch on a chat and activates it atomically.
 * 채팅에 새 브랜치를 생성하고 원자적으로 활성화한다.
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
 * 채팅의 활성 브랜치 포인터를 설정한다.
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
