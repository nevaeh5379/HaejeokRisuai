import { type Kysely, type Transaction } from "kysely";
import type { PostgresDatabase } from "../kysely/type.ts";
import { chunkIds, safeInsertBatchRows } from "../kysely/schemaMetadata.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

/** Existing branch-graph state loaded for a batch of chat IDs. 채팅 ID 배치에 대해 조회한 기존 브랜치 그래프 상태. */
interface BranchGraphState {
  existingChatIds: Set<string>;
  branchesByChat: Map<string, string[]>;
  activeChatIds: Set<string>;
}

/** One branch link row queued for insertion. 삽입 대기 중인 브랜치 링크 행 하나. */
interface BranchLinkInsertRow {
  chat_id: string;
  message_id: string;
  parent_message_id: string | null;
  origin_branch_id: string;
}

/** One branch link summary used to advance branch head pointers. 브랜치 헤드 포인터 전진에 쓰이는 링크 요약 하나. */
interface InsertedBranchLinkSummary {
  chat_id: string;
  message_id: string;
  origin_branch_id: string;
}

/** One incoming message entry awaiting branch linking. 브랜치 연결을 대기하는 수신 메시지 항목 하나. */
interface IncomingBranchMessage {
  chatId: string;
  id: string;
  position: number;
}

/**
 * Loads existing chat IDs, branch IDs, and active-branch markers for a batch of chats.
 * 채팅 배치의 기존 채팅 ID, 브랜치 ID, 활성 브랜치 표시를 조회한다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param ids - Deduplicated chat IDs. 중복 제거된 채팅 ID 목록.
 * @returns Aggregated branch-graph existence state. 집계된 브랜치 그래프 존재 상태.
 */
async function loadBranchGraphState(
  trx: DbOrTrx,
  ids: readonly string[],
): Promise<BranchGraphState> {
  const existingChatIds = new Set<string>();
  const branchesByChat = new Map<string, string[]>();
  const activeChatIds = new Set<string>();

  for (const chunk of chunkIds(ids, "sqlite")) {
    const [chats, branches, actives] = await Promise.all([
      trx
        .selectFrom("chat.chats")
        .select("id")
        .where("id", "in", chunk)
        .execute(),
      trx
        .selectFrom("chat.branches")
        .select(["chat_id", "id"])
        .where("chat_id", "in", chunk)
        .execute(),
      trx
        .selectFrom("chat.active_branches")
        .select("chat_id")
        .where("chat_id", "in", chunk)
        .execute(),
    ]);
    for (const chat of chats) existingChatIds.add(chat.id);
    for (const branch of branches) {
      const list = branchesByChat.get(branch.chat_id) ?? [];
      list.push(branch.id);
      branchesByChat.set(branch.chat_id, list);
    }
    for (const active of actives) activeChatIds.add(active.chat_id);
  }

  return { existingChatIds, branchesByChat, activeChatIds };
}

/**
 * Loads the latest message ID per chat ordered by descending position and ID.
 * 내림차순 위치·ID 기준으로 채팅별 최신 메시지 ID를 조회한다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param chatIds - Chat IDs lacking root branches. 루트 브랜치가 없는 채팅 ID 목록.
 * @returns Map from chat ID to its latest message ID. 채팅 ID별 최신 메시지 ID 맵.
 */
async function loadLatestMessageByChat(
  trx: DbOrTrx,
  chatIds: readonly string[],
): Promise<Map<string, string>> {
  const headByChat = new Map<string, string>();
  for (const chunk of chunkIds(chatIds, "sqlite")) {
    const msgRows = await trx
      .selectFrom("chat.messages")
      .select(["chat_id", "id", "position"])
      .where("chat_id", "in", chunk)
      .orderBy("chat_id", "asc")
      .orderBy("position", "desc")
      .orderBy("id", "desc")
      .execute();
    for (const row of msgRows) {
      if (!headByChat.has(row.chat_id)) {
        headByChat.set(row.chat_id, row.id);
      }
    }
  }
  return headByChat;
}

/**
 * Inserts missing `:root` branch records for chats that currently have no branches.
 * 현재 브랜치가 없는 채팅에 누락된 `:root` 브랜치 레코드를 삽입한다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param chatsNeedingRoot - Chat IDs missing root branches. 루트 브랜치가 필요한 채팅 ID 목록.
 * @param branchesByChat - Mutable branch list map updated in place. 제자리에서 갱신되는 브랜치 목록 맵.
 */
async function insertMissingRootBranches(
  trx: DbOrTrx,
  chatsNeedingRoot: readonly string[],
  branchesByChat: Map<string, string[]>,
): Promise<void> {
  const headByChat = await loadLatestMessageByChat(trx, chatsNeedingRoot);
  const rootRows = chatsNeedingRoot.map((chatId) => ({
    chat_id: chatId,
    id: `${chatId}:root`,
    parent_branch_id: null,
    fork_message_id: null,
    head_message_id: headByChat.get(chatId) ?? null,
    reason: "root" as const,
    created_at: 0,
  }));
  const rootBatch = safeInsertBatchRows("sqlite", 7);
  for (let i = 0; i < rootRows.length; i += rootBatch) {
    await trx
      .insertInto("chat.branches")
      .values(rootRows.slice(i, i + rootBatch))
      .onConflict((oc) => oc.columns(["chat_id", "id"]).doNothing())
      .execute();
  }
  for (const chatId of chatsNeedingRoot) {
    branchesByChat.set(chatId, [`${chatId}:root`]);
  }
}

/**
 * Appends linear parent-to-child root branch link rows for sorted chat messages.
 * 정렬된 채팅 메시지에 대해 선형 부모-자식 루트 브랜치 링크 행을 누적한다.
 *
 * @param target - Output link row array. 출력 링크 행 배열.
 * @param msgRows - Messages ordered by chat, ascending position, and ID. 채팅·오름차순 위치·ID로 정렬된 메시지 목록.
 */
function appendLinearRootLinks(
  target: BranchLinkInsertRow[],
  msgRows: readonly { chat_id: string; id: string }[],
): void {
  let prevChatId: string | null = null;
  let prevMsgId: string | null = null;
  for (const msg of msgRows) {
    if (msg.chat_id !== prevChatId) {
      prevChatId = msg.chat_id;
      prevMsgId = null;
    }
    target.push({
      chat_id: msg.chat_id,
      message_id: msg.id,
      parent_message_id: prevMsgId,
      origin_branch_id: `${msg.chat_id}:root`,
    });
    prevMsgId = msg.id;
  }
}

/**
 * Inserts linear root message branch links for single-root chats lacking an active pointer.
 * 활성 포인터가 없는 단일 루트 채팅에 선형 루트 메시지 브랜치 링크를 삽입한다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param chatsNeedingLinks - Chat IDs requiring root link backfill. 루트 링크 백필이 필요한 채팅 ID 목록.
 */
async function insertLinearRootLinks(
  trx: DbOrTrx,
  chatsNeedingLinks: readonly string[],
): Promise<void> {
  const linkRows: BranchLinkInsertRow[] = [];
  for (const chunk of chunkIds(chatsNeedingLinks, "sqlite")) {
    const msgRows = await trx
      .selectFrom("chat.messages")
      .select(["chat_id", "id", "position"])
      .where("chat_id", "in", chunk)
      .orderBy("chat_id", "asc")
      .orderBy("position", "asc")
      .orderBy("id", "asc")
      .execute();
    appendLinearRootLinks(linkRows, msgRows);
  }
  const linkBatch = safeInsertBatchRows("sqlite", 4);
  for (let i = 0; i < linkRows.length; i += linkBatch) {
    await trx
      .insertInto("chat.message_branch_links")
      .values(linkRows.slice(i, i + linkBatch))
      .onConflict((oc) => oc.columns(["chat_id", "message_id"]).doNothing())
      .execute();
  }
}

/**
 * Ensures root branch records, linear branch links, and active branch pointers
 * exist for each specified chat that has not been initialized yet.
 * 아직 초기화되지 않은 각 채팅에 대해 루트 브랜치 레코드·선형 링크·활성 브랜치 포인터를 보장한다.
 */
export async function ensureChatBranchGraphs(
  trx: DbOrTrx,
  chatIds: readonly string[],
): Promise<void> {
  const ids = [
    ...new Set(chatIds.filter((id) => typeof id === "string" && id.length > 0)),
  ];
  if (ids.length === 0) return;

  const { existingChatIds, branchesByChat, activeChatIds } =
    await loadBranchGraphState(trx, ids);

  const chatsNeedingRoot = [...existingChatIds].filter(
    (id) => (branchesByChat.get(id)?.length ?? 0) === 0,
  );
  if (chatsNeedingRoot.length > 0) {
    await insertMissingRootBranches(trx, chatsNeedingRoot, branchesByChat);
  }

  const singleRootChats = [...existingChatIds].filter((chatId) => {
    const list = branchesByChat.get(chatId);
    return (
      list !== undefined && list.length === 1 && list[0] === `${chatId}:root`
    );
  });
  if (singleRootChats.length === 0) return;

  const chatsNeedingLinks = singleRootChats.filter(
    (chatId) => !activeChatIds.has(chatId),
  );
  if (chatsNeedingLinks.length > 0) {
    await insertLinearRootLinks(trx, chatsNeedingLinks);
  }

  const activeRows = singleRootChats.map((chatId) => ({
    chat_id: chatId,
    branch_id: `${chatId}:root`,
  }));
  const activeBatch = safeInsertBatchRows("sqlite", 2);
  for (let i = 0; i < activeRows.length; i += activeBatch) {
    await trx
      .insertInto("chat.active_branches")
      .values(activeRows.slice(i, i + activeBatch))
      .onConflict((oc) => oc.column("chat_id").doNothing())
      .execute();
  }
}

/**
 * Ensures the branch graph exists for a chat and returns its active branch ID, or `null` if missing.
 * 채팅의 브랜치 그래프를 보장하고 활성 브랜치 ID를 반환한다. 채팅이 없으면 `null`을 반환한다.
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

/** One branch head reached by an insert batch. 삽입 배치에서 도달한 브랜치 헤드. */
type BranchHead = {
  chatId: string;
  branchId: string;
  messageId: string;
  position: number;
};

/** Keeps the deepest inserted message per branch as the new head. 브랜치별로 가장 깊은 삽입 메시지를 새 헤드로 유지한다. */
function collectBranchHeads(
  incoming: readonly IncomingBranchMessage[],
  inserted: readonly InsertedBranchLinkSummary[],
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
 * Loads active branch IDs and branch head pointers for a batch of chat IDs.
 * 채팅 ID 배치에 대한 활성 브랜치 ID와 브랜치 헤드 포인터를 조회한다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param uniqueChatIds - Deduplicated chat IDs. 중복 제거된 채팅 ID 목록.
 * @returns Active branch map and branch head pointer map. 활성 브랜치 맵과 브랜치 헤드 포인터 맵.
 */
async function loadActiveBranchHeads(
  trx: DbOrTrx,
  uniqueChatIds: readonly string[],
) {
  const activeBranchByChat = new Map<string, string>();
  const headByBranchKey = new Map<string, string | null>();
  for (const chunk of chunkIds(uniqueChatIds, "sqlite")) {
    const [actives, branches] = await Promise.all([
      trx
        .selectFrom("chat.active_branches")
        .select(["chat_id", "branch_id"])
        .where("chat_id", "in", chunk)
        .execute(),
      trx
        .selectFrom("chat.branches")
        .select(["chat_id", "id", "head_message_id"])
        .where("chat_id", "in", chunk)
        .execute(),
    ]);
    for (const active of actives) {
      activeBranchByChat.set(active.chat_id, active.branch_id);
    }
    for (const branch of branches) {
      headByBranchKey.set(
        `${branch.chat_id}\0${branch.id}`,
        branch.head_message_id,
      );
    }
  }
  return { activeBranchByChat, headByBranchKey };
}

/**
 * Loads existing message-branch link keys for the grouped incoming messages.
 * 채팅별로 묶인 수신 메시지에 대해 이미 존재하는 메시지-브랜치 링크 키를 조회한다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param incomingByChat - Incoming messages grouped by chat ID. 채팅 ID별로 묶인 수신 메시지 맵.
 * @returns Set of `${chatId}\0${messageId}` keys already linked. 이미 연결된 `${chatId}\0${messageId}` 키 집합.
 */
async function loadExistingLinkKeys(
  trx: DbOrTrx,
  incomingByChat: ReadonlyMap<string, readonly IncomingBranchMessage[]>,
): Promise<Set<string>> {
  const existingLinkKeys = new Set<string>();
  for (const [chatId, items] of incomingByChat) {
    const msgIds = [...new Set(items.map((item) => item.id))];
    for (const chunk of chunkIds(msgIds, "sqlite")) {
      const existing = await trx
        .selectFrom("chat.message_branch_links")
        .select("message_id")
        .where("chat_id", "=", chatId)
        .where("message_id", "in", chunk)
        .execute();
      for (const row of existing) {
        existingLinkKeys.add(`${chatId}\0${row.message_id}`);
      }
    }
  }
  return existingLinkKeys;
}

/**
 * Appends branch-link insert rows for one chat's unlinked incoming messages.
 * 한 채팅의 미연결 수신 메시지에 대한 브랜치 링크 삽입 행을 추가한다.
 *
 * @param chatId - Target chat ID. 대상 채팅 ID.
 * @param items - Incoming messages for this chat. 이 채팅의 수신 메시지 목록.
 * @param activeBranchId - Active branch ID for this chat. 이 채팅의 활성 브랜치 ID.
 * @param initialHeadId - Current head message ID on the active branch. 활성 브랜치의 현재 헤드 메시지 ID.
 * @param existingLinkKeys - Set of already linked message keys. 이미 연결된 메시지 키 집합.
 * @param newLinks - Mutable output list of link insert rows. 링크 삽입 행 출력 목록.
 * @param insertedSummaries - Mutable output list of inserted link summaries. 삽입된 링크 요약 출력 목록.
 */
function appendChatIncomingLinks(
  params: {
    chatId: string;
    items: readonly IncomingBranchMessage[];
    activeBranchId: string;
    initialHeadId: string | null;
    existingLinkKeys: ReadonlySet<string>;
  },
  newLinks: BranchLinkInsertRow[],
  insertedSummaries: InsertedBranchLinkSummary[],
): void {
  const sortedUnlinked = params.items
    .filter((item) => !params.existingLinkKeys.has(`${params.chatId}\0${item.id}`))
    .sort((a, b) =>
      a.position !== b.position
        ? a.position - b.position
        : a.id.localeCompare(b.id),
    );

  const seenInBatch = new Set<string>();
  let previousId = params.initialHeadId;
  for (const item of sortedUnlinked) {
    if (seenInBatch.has(item.id)) continue;
    seenInBatch.add(item.id);
    newLinks.push({
      chat_id: params.chatId,
      message_id: item.id,
      parent_message_id: previousId,
      origin_branch_id: params.activeBranchId,
    });
    insertedSummaries.push({
      chat_id: params.chatId,
      message_id: item.id,
      origin_branch_id: params.activeBranchId,
    });
    previousId = item.id;
  }
}

/**
 * Groups incoming messages by chat ID, excluding chats without an active branch.
 * 활성 브랜치가 없는 채팅을 제외하고 수신 메시지를 채팅 ID별로 묶는다.
 *
 * @param incoming - Incoming message entries. 수신 메시지 항목 목록.
 * @param activeBranchByChat - Map of chat ID to active branch ID. 채팅 ID별 활성 브랜치 ID 맵.
 * @returns Grouped incoming messages keyed by chat ID. 채팅 ID별 수신 메시지 맵.
 */
function groupIncomingByActiveChat(
  incoming: readonly IncomingBranchMessage[],
  activeBranchByChat: ReadonlyMap<string, string>,
): Map<string, IncomingBranchMessage[]> {
  const incomingByChat = new Map<string, IncomingBranchMessage[]>();
  for (const item of incoming) {
    if (!activeBranchByChat.has(item.chatId)) continue;
    const list = incomingByChat.get(item.chatId) ?? [];
    list.push(item);
    incomingByChat.set(item.chatId, list);
  }
  return incomingByChat;
}

/**
 * Inserts collected branch links and advances each affected branch's head pointer.
 * 수집된 브랜치 링크를 삽입하고 영향받은 각 브랜치의 헤드 포인터를 전진시킨다.
 *
 * @param trx - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param incoming - Original incoming message entries. 원본 수신 메시지 항목 목록.
 * @param newLinks - Branch link rows to insert. 삽입할 브랜치 링크 행 목록.
 * @param insertedSummaries - Summaries of inserted links for head calculation. 헤드 계산용 삽입 링크 요약 목록.
 */
async function persistBranchLinksAndHeads(
  trx: DbOrTrx,
  incoming: readonly IncomingBranchMessage[],
  newLinks: readonly BranchLinkInsertRow[],
  insertedSummaries: readonly InsertedBranchLinkSummary[],
): Promise<void> {
  if (newLinks.length === 0) return;

  const linkBatch = safeInsertBatchRows("sqlite", 4);
  for (let i = 0; i < newLinks.length; i += linkBatch) {
    await trx
      .insertInto("chat.message_branch_links")
      .values(newLinks.slice(i, i + linkBatch))
      .onConflict((oc) => oc.columns(["chat_id", "message_id"]).doNothing())
      .execute();
  }

  const heads = collectBranchHeads(incoming, insertedSummaries);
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
 * Inserts one unlinked message into the middle of an active branch right before
 * `successorId`, re-parenting `successorId` to the inserted message without
 * moving the branch head pointer.
 * 미연결 메시지 하나를 활성 브랜치의 `successorId` 직전에 삽입하고,
 * 브랜치 헤드 포인터를 이동하지 않은 채 `successorId`의 부모를 새 메시지로
 * 재연결함.
 */
async function insertMidBranchLink(
  trx: DbOrTrx,
  chatId: string,
  activeBranchId: string,
  messageId: string,
  successorId: string,
): Promise<void> {
  const successorLink = await trx
    .selectFrom("chat.message_branch_links")
    .select("parent_message_id")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", successorId)
    .executeTakeFirst();
  const prevParentId = successorLink?.parent_message_id ?? null;

  await trx
    .insertInto("chat.message_branch_links")
    .values({
      chat_id: chatId,
      message_id: messageId,
      parent_message_id: prevParentId,
      origin_branch_id: activeBranchId,
    })
    .onConflict((oc) => oc.columns(["chat_id", "message_id"]).doNothing())
    .execute();

  await trx
    .updateTable("chat.message_branch_links")
    .set({ parent_message_id: messageId })
    .where("chat_id", "=", chatId)
    .where("message_id", "=", successorId)
    .execute();
}

/**
 * Finds the earliest existing linked message in the chat whose `position` is
 * greater than or equal to `targetPosition` (excluding `excludeId`), or `null`
 * when the new message belongs at the tail of the active branch.
 * 해당 채팅에서 `position`이 `targetPosition` 이상인 가장 앞선 기존 연결
 * 메시지(`excludeId` 제외)를 찾으며, 활성 브랜치 끝에 추가해야 하면 `null`을
 * 반환함.
 */
async function findBranchSuccessorId(
  trx: DbOrTrx,
  chatId: string,
  targetPosition: number,
  excludeId: string,
): Promise<string | null> {
  const row = await trx
    .selectFrom("chat.messages as m")
    .innerJoin("chat.message_branch_links as l", (join) =>
      join
        .onRef("l.chat_id", "=", "m.chat_id")
        .onRef("l.message_id", "=", "m.id"),
    )
    .select("m.id")
    .where("m.chat_id", "=", chatId)
    .where("m.id", "!=", excludeId)
    .where("m.position", ">=", targetPosition)
    .orderBy("m.position", "asc")
    .orderBy("m.id", "asc")
    .executeTakeFirst();
  return row?.id ?? null;
}

/**
 * Links newly inserted messages to each chat's active branch, inserting in-place
 * when a message's `position` precedes an existing linked message and otherwise
 * appending to the branch head.
 * 새로 삽입된 메시지를 각 채팅의 활성 브랜치에 연결하며, 메시지의 `position`이
 * 기존 연결 메시지보다 앞설 때는 해당 위치에 삽입하고 그 외에는 브랜치 헤드에
 * 추가한다.
 */
export async function linkIncomingMessagesToActiveBranches(
  trx: DbOrTrx,
  incoming: readonly IncomingBranchMessage[],
): Promise<void> {
  if (incoming.length === 0) return;

  const uniqueChatIds = [...new Set(incoming.map((item) => item.chatId))];
  const { activeBranchByChat, headByBranchKey } = await loadActiveBranchHeads(
    trx,
    uniqueChatIds,
  );
  const incomingByChat = groupIncomingByActiveChat(
    incoming,
    activeBranchByChat,
  );
  const existingLinkKeys = await loadExistingLinkKeys(trx, incomingByChat);
  const newLinks: BranchLinkInsertRow[] = [];
  const insertedSummaries: InsertedBranchLinkSummary[] = [];

  for (const [chatId, items] of incomingByChat) {
    const activeBranchId = activeBranchByChat.get(chatId);
    const branchKey = `${chatId}\0${activeBranchId}`;
    if (!activeBranchId || !headByBranchKey.has(branchKey)) continue;

    const tailItems: IncomingBranchMessage[] = [];
    for (const item of items) {
      if (existingLinkKeys.has(`${chatId}\0${item.id}`)) continue;
      const successorId = await findBranchSuccessorId(
        trx,
        chatId,
        item.position,
        item.id,
      );
      if (successorId) {
        await insertMidBranchLink(
          trx,
          chatId,
          activeBranchId,
          item.id,
          successorId,
        );
      } else {
        tailItems.push(item);
      }
    }

    if (tailItems.length > 0) {
      appendChatIncomingLinks(
        {
          chatId,
          items: tailItems,
          activeBranchId,
          initialHeadId: headByBranchKey.get(branchKey) ?? null,
          existingLinkKeys,
        },
        newLinks,
        insertedSummaries,
      );
    }
  }

  await persistBranchLinksAndHeads(trx, incoming, newLinks, insertedSummaries);
}

/**
 * Re-parents children and branch heads before deleting messages from `chat.messages`.
 * `chat.messages`에서 메시지를 삭제하기 전에 자식과 브랜치 헤드의 부모를 재연결한다.
 */
export async function detachMessagesFromBranchGraph(
  trx: DbOrTrx,
  deletions: readonly { chatId: string; ids: readonly string[] }[],
): Promise<void> {
  for (const deletion of deletions) {
    for (const messageId of deletion.ids) {
      const removed = await trx
        .selectFrom("chat.message_branch_links")
        .select("parent_message_id")
        .where("chat_id", "=", deletion.chatId)
        .where("message_id", "=", messageId)
        .executeTakeFirst();
      const parentMessageId = removed?.parent_message_id ?? null;

      await trx
        .updateTable("chat.message_branch_links")
        .set({ parent_message_id: parentMessageId })
        .where("chat_id", "=", deletion.chatId)
        .where("parent_message_id", "=", messageId)
        .execute();

      await trx
        .updateTable("chat.branches")
        .set({ head_message_id: parentMessageId })
        .where("chat_id", "=", deletion.chatId)
        .where("head_message_id", "=", messageId)
        .execute();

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
