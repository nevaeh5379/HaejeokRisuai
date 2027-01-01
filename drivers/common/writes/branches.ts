import type { Transaction } from "kysely";
import type {
  BranchGraphWrite,
  BranchLink,
} from "../../../shared/protocol/domain/storageWrites.ts";
import type { ChatTables } from "../../../shared/protocol/tables/chat.ts";

/** Minimal table subset required by branch graph write helpers across drivers. 드라이버 공용 분기 그래프 쓰기 헬퍼가 요구하는 최소 테이블 집합. */
export type BranchWriteTables = Pick<
  ChatTables,
  | "chat.chats"
  | "chat.branches"
  | "chat.active_branches"
  | "chat.message_branch_links"
> & {
  "chat.messages": Pick<
    ChatTables["chat.messages"],
    "chat_id" | "id" | "position"
  >;
};

type BranchWriteTrx = Transaction<BranchWriteTables>;
type BranchRow = BranchGraphWrite["branches"][number];
type ActiveBranchRow = BranchGraphWrite["activeBranches"][number];
type MessageRef = { chatId: string; messageId: string };

const ID_CHUNK_SIZE = 400;
const PAIR_PARAM_BUDGET = 300;

/** Builds a collision-free composite lookup key for `(chatId, itemId)`. `(chatId, itemId)` 복합 조회 키를 생성한다. */
function pairKey(chatId: string, itemId: string): string {
  return `${chatId}\0${itemId}`;
}

/** Returns a non-empty identifier string, or `null` when empty or absent. 비어 있지 않은 식별자 문자열을 반환하며 없거나 빈 문자열이면 `null`을 반환한다. */
function nonEmptyId(value: string | null | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

/** Loads existing chat IDs from `chat.chats` for a bounded candidate set. 후보 집합 중 `chat.chats`에 실제 존재하는 채팅 ID를 조회한다. */
async function loadExistingChatIds(
  trx: BranchWriteTrx,
  chatIds: readonly string[],
): Promise<Set<string>> {
  const existing = new Set<string>();
  const unique = [...new Set(chatIds)];
  for (let i = 0; i < unique.length; i += ID_CHUNK_SIZE) {
    const rows = await trx
      .selectFrom("chat.chats")
      .select("id")
      .where("id", "in", unique.slice(i, i + ID_CHUNK_SIZE))
      .execute();
    for (const row of rows) existing.add(row.id);
  }
  return existing;
}

/** Queries `chat.messages` for one bounded `(chatIds, messageIds)` batch and adds matches to `existing`. 제한된 `(chatIds, messageIds)` 배치에 대해 `chat.messages`를 조회해 일치 키를 `existing`에 추가한다. */
async function queryMessageKeyBatch(
  trx: BranchWriteTrx,
  chatBatch: readonly string[],
  idBatch: readonly string[],
  existing: Set<string>,
): Promise<void> {
  if (chatBatch.length === 0 || idBatch.length === 0) return;
  const rows = await trx
    .selectFrom("chat.messages")
    .select(["chat_id", "id"])
    .where("chat_id", "in", chatBatch)
    .where("id", "in", idBatch)
    .execute();
  for (const row of rows) existing.add(pairKey(row.chat_id, row.id));
}

/** Loads the set of `pairKey(chatId, messageId)` entries that exist in `chat.messages`. `chat.messages`에 실제 존재하는 `pairKey(chatId, messageId)` 집합을 조회한다. */
async function loadExistingMessageKeys(
  trx: BranchWriteTrx,
  refs: readonly MessageRef[],
): Promise<Set<string>> {
  const existing = new Set<string>();
  const byChat = new Map<string, Set<string>>();
  for (const { chatId, messageId } of refs) {
    let ids = byChat.get(chatId);
    if (!ids) {
      ids = new Set<string>();
      byChat.set(chatId, ids);
    }
    ids.add(messageId);
  }

  let chatBatch: string[] = [];
  let idBatch: string[] = [];
  const flush = async (): Promise<void> => {
    await queryMessageKeyBatch(trx, chatBatch, idBatch, existing);
    chatBatch = [];
    idBatch = [];
  };

  for (const [chatId, messageIds] of byChat) {
    const idList = [...messageIds];
    if (idList.length >= PAIR_PARAM_BUDGET) {
      await flush();
      for (let i = 0; i < idList.length; i += PAIR_PARAM_BUDGET) {
        await queryMessageKeyBatch(
          trx,
          [chatId],
          idList.slice(i, i + PAIR_PARAM_BUDGET),
          existing,
        );
      }
      continue;
    }
    if (chatBatch.length + 1 + idBatch.length + idList.length > PAIR_PARAM_BUDGET) {
      await flush();
    }
    chatBatch.push(chatId);
    idBatch.push(...idList);
  }
  await flush();
  return existing;
}

/** Loads the latest persisted message ID per chat for chats needing head recovery. 헤드 복구가 필요한 채팅별 최신 저장 메시지 ID를 조회한다. */
async function loadLatestMessageByChat(
  trx: BranchWriteTrx,
  chatIds: readonly string[],
): Promise<Map<string, string>> {
  const latest = new Map<string, string>();
  const unique = [...new Set(chatIds)];
  for (let i = 0; i < unique.length; i += 200) {
    const rows = await trx
      .selectFrom("chat.messages")
      .select(["chat_id", "id", "position"])
      .where("chat_id", "in", unique.slice(i, i + 200))
      .orderBy("chat_id", "asc")
      .orderBy("position", "desc")
      .orderBy("id", "desc")
      .execute();
    for (const row of rows) {
      if (!latest.has(row.chat_id)) latest.set(row.chat_id, row.id);
    }
  }
  return latest;
}

/** Deduplicates branches by `(chatId, id)` for existing chats and indexes valid branch IDs per chat. 존재하는 채팅의 분기를 `(chatId, id)`로 중복 제거하고 채팅별 유효 분기 ID를 인덱싱한다. */
function collectValidBranches(
  branches: readonly BranchRow[],
  existingChats: ReadonlySet<string>,
): { deduped: BranchRow[]; branchIdsByChat: Map<string, Set<string>> } {
  const byKey = new Map<string, BranchRow>();
  for (const row of branches) {
    if (!existingChats.has(row.chatId)) continue;
    byKey.set(pairKey(row.chatId, row.id), row);
  }
  const deduped = [...byKey.values()];
  const branchIdsByChat = new Map<string, Set<string>>();
  for (const row of deduped) {
    let ids = branchIdsByChat.get(row.chatId);
    if (!ids) {
      ids = new Set<string>();
      branchIdsByChat.set(row.chatId, ids);
    }
    ids.add(row.id);
  }
  return { deduped, branchIdsByChat };
}

/** Returns a message ID when it exists in `chat.messages` for `chatId`, otherwise `null`. `chatId`의 `chat.messages`에 존재하는 메시지 ID면 반환하고 아니면 `null`을 반환한다. */
function existingChatMessageId(
  chatId: string,
  rawId: string | null | undefined,
  existingMessages: ReadonlySet<string>,
): string | null {
  const id = nonEmptyId(rawId);
  return id && existingMessages.has(pairKey(chatId, id)) ? id : null;
}

/** Returns a non-self parent branch ID present in the same chat, otherwise `null`. 동일 채팅에 존재하는 자기 자신이 아닌 부모 분기 ID면 반환하고 아니면 `null`을 반환한다. */
function existingParentBranchId(
  row: BranchRow,
  branchIdsByChat: ReadonlyMap<string, ReadonlySet<string>>,
): string | null {
  const parentId = nonEmptyId(row.parentBranchId);
  if (!parentId || parentId === row.id) return null;
  return branchIdsByChat.get(row.chatId)?.has(parentId) ? parentId : null;
}

/** Lookup indices used while repairing branch foreign-key references. 분기 외래 키 참조 복구 시 사용하는 조회 인덱스. */
interface BranchLookupContext {
  branchIdsByChat: ReadonlyMap<string, ReadonlySet<string>>;
  existingMessages: ReadonlySet<string>;
  latestByChat: ReadonlyMap<string, string>;
}

/** Picks a valid head message ID for a branch, repairing dangling references. 분기의 유효한 헤드 메시지 ID를 선택하며 끊어진 참조를 복구한다. */
function pickBranchHeadMessageId(
  row: BranchRow,
  parentBranchId: string | null,
  forkMessageId: string | null,
  ctx: BranchLookupContext,
): string | null {
  const rawHead = nonEmptyId(row.headMessageId);
  if (!rawHead) return null;
  if (ctx.existingMessages.has(pairKey(row.chatId, rawHead))) return rawHead;
  if (forkMessageId) return forkMessageId;
  const isRootBranch = row.reason === "root" || parentBranchId === null;
  return isRootBranch ? (ctx.latestByChat.get(row.chatId) ?? null) : null;
}

/** Resolves one branch row's parent, fork, and head references against persisted rows. 저장된 행을 기준으로 단일 분기 행의 부모·포크·헤드 참조를 정리한다. */
function normalizeBranchRow(
  row: BranchRow,
  ctx: BranchLookupContext,
): BranchRow {
  const parentBranchId = existingParentBranchId(row, ctx.branchIdsByChat);
  const forkMessageId = existingChatMessageId(
    row.chatId,
    row.forkMessageId,
    ctx.existingMessages,
  );
  const headMessageId = pickBranchHeadMessageId(
    row,
    parentBranchId,
    forkMessageId,
    ctx,
  );
  return { ...row, parentBranchId, forkMessageId, headMessageId };
}

/** Repairs dangling branch foreign-key references against persisted `chat.messages` rows. 저장된 `chat.messages` 행을 기준으로 끊어진 분기 외래 키 참조를 복구한다. */
async function sanitizeBranches(
  trx: BranchWriteTrx,
  branches: readonly BranchRow[],
  existingChats: ReadonlySet<string>,
): Promise<{
  branches: BranchRow[];
  branchIdsByChat: Map<string, Set<string>>;
}> {
  const { deduped, branchIdsByChat } = collectValidBranches(
    branches,
    existingChats,
  );
  const refs: MessageRef[] = [];
  for (const row of deduped) {
    const forkId = nonEmptyId(row.forkMessageId);
    const headId = nonEmptyId(row.headMessageId);
    if (forkId) refs.push({ chatId: row.chatId, messageId: forkId });
    if (headId) refs.push({ chatId: row.chatId, messageId: headId });
  }
  const existingMessages = await loadExistingMessageKeys(trx, refs);
  const chatsNeedingHead = deduped
    .filter((row) => {
      const headId = nonEmptyId(row.headMessageId);
      return Boolean(headId && !existingMessages.has(pairKey(row.chatId, headId)));
    })
    .map((row) => row.chatId);
  const latestByChat = await loadLatestMessageByChat(trx, chatsNeedingHead);

  const lookup: BranchLookupContext = {
    branchIdsByChat,
    existingMessages,
    latestByChat,
  };
  const sanitized = deduped.map((row) => normalizeBranchRow(row, lookup));
  return { branches: sanitized, branchIdsByChat };
}

/** Maps each chat to its root (or first) branch ID. 각 채팅을 루트(또는 첫 번째) 분기 ID에 매핑한다. */
function buildRootBranchMap(branches: readonly BranchRow[]): Map<string, string> {
  const rootByChat = new Map<string, string>();
  for (const row of branches) {
    if (row.reason === "root" || !rootByChat.has(row.chatId)) {
      rootByChat.set(row.chatId, row.id);
    }
  }
  return rootByChat;
}

/** Keeps active-branch pointers aligned with the sanitized branch set for each chat. 각 채팅의 정리된 분기 집합에 맞게 활성 분기 포인터를 정렬한다. */
function sanitizeActiveBranches(
  activeBranches: readonly ActiveBranchRow[],
  branches: readonly BranchRow[],
  branchIdsByChat: ReadonlyMap<string, ReadonlySet<string>>,
): ActiveBranchRow[] {
  const rootByChat = buildRootBranchMap(branches);
  const activeByChat = new Map<string, string>(rootByChat);
  for (const row of activeBranches) {
    if (branchIdsByChat.get(row.chatId)?.has(row.branchId)) {
      activeByChat.set(row.chatId, row.branchId);
    }
  }
  return Array.from(activeByChat, ([chatId, branchId]) => ({
    chatId,
    branchId,
  }));
}

/** Clears existing branch graph rows for affected chats before re-inserting. 재삽입 전에 영향받는 채팅의 기존 분기 그래프 행을 삭제한다. */
async function clearChatGraphs(
  trx: BranchWriteTrx,
  chatIds: readonly string[],
): Promise<void> {
  for (let i = 0; i < chatIds.length; i += 500) {
    const chunk = chatIds.slice(i, i + 500);
    await trx
      .deleteFrom("chat.active_branches")
      .where("chat_id", "in", chunk)
      .execute();
    await trx
      .deleteFrom("chat.message_branch_links")
      .where("chat_id", "in", chunk)
      .execute();
    await trx
      .deleteFrom("chat.branches")
      .where("chat_id", "in", chunk)
      .execute();
  }
}

/** Upserts sanitized branch and active-branch rows in bounded batches. 정리된 분기와 활성 분기 행을 제한된 배치로 업서트한다. */
async function writeBranchRows(
  trx: BranchWriteTrx,
  branches: readonly BranchRow[],
  activeBranches: readonly ActiveBranchRow[],
): Promise<void> {
  for (let i = 0; i < branches.length; i += 128) {
    await trx
      .insertInto("chat.branches")
      .values(
        branches.slice(i, i + 128).map((row) => ({
          chat_id: row.chatId,
          id: row.id,
          parent_branch_id: row.parentBranchId,
          fork_message_id: row.forkMessageId,
          head_message_id: row.headMessageId,
          reason: row.reason,
          created_at: row.createdAt,
        })),
      )
      .onConflict((oc) =>
        oc.columns(["chat_id", "id"]).doUpdateSet((eb) => ({
          parent_branch_id: eb.ref("excluded.parent_branch_id"),
          fork_message_id: eb.ref("excluded.fork_message_id"),
          head_message_id: eb.ref("excluded.head_message_id"),
          reason: eb.ref("excluded.reason"),
          created_at: eb.ref("excluded.created_at"),
        })),
      )
      .execute();
  }
  for (let i = 0; i < activeBranches.length; i += 400) {
    await trx
      .insertInto("chat.active_branches")
      .values(
        activeBranches
          .slice(i, i + 400)
          .map((row) => ({ chat_id: row.chatId, branch_id: row.branchId })),
      )
      .onConflict((oc) =>
        oc
          .column("chat_id")
          .doUpdateSet((eb) => ({ branch_id: eb.ref("excluded.branch_id") })),
      )
      .execute();
  }
}

/** Replaces graph metadata for the supplied chats. 전달한 채팅의 분기 그래프 메타데이터를 교체한다. */
export async function replaceGraphs(
  trx: BranchWriteTrx,
  input: BranchGraphWrite,
): Promise<void> {
  const candidateChatIds = [
    ...new Set([
      ...input.branches.map((row) => row.chatId),
      ...input.activeBranches.map((row) => row.chatId),
    ]),
  ];
  const existingChats = await loadExistingChatIds(trx, candidateChatIds);
  const { branches, branchIdsByChat } = await sanitizeBranches(
    trx,
    input.branches,
    existingChats,
  );
  const activeBranches = sanitizeActiveBranches(
    input.activeBranches,
    branches,
    branchIdsByChat,
  );
  await clearChatGraphs(trx, [...new Set(branches.map((row) => row.chatId))]);
  await writeBranchRows(trx, branches, activeBranches);
}

/** Loads persisted branch IDs and fallback root branch IDs for a set of chats. 채팅 집합에 대해 저장된 분기 ID와 대체 루트 분기 ID를 조회한다. */
async function loadPersistedBranches(
  trx: BranchWriteTrx,
  chatIds: readonly string[],
): Promise<{
  branchIdsByChat: Map<string, Set<string>>;
  rootByChat: Map<string, string>;
}> {
  const branchIdsByChat = new Map<string, Set<string>>();
  const rootByChat = new Map<string, string>();
  const unique = [...new Set(chatIds)];
  for (let i = 0; i < unique.length; i += ID_CHUNK_SIZE) {
    const rows = await trx
      .selectFrom("chat.branches")
      .select(["chat_id", "id", "reason"])
      .where("chat_id", "in", unique.slice(i, i + ID_CHUNK_SIZE))
      .execute();
    for (const row of rows) {
      let ids = branchIdsByChat.get(row.chat_id);
      if (!ids) {
        ids = new Set<string>();
        branchIdsByChat.set(row.chat_id, ids);
      }
      ids.add(row.id);
      if (row.reason === "root" || !rootByChat.has(row.chat_id)) {
        rootByChat.set(row.chat_id, row.id);
      }
    }
  }
  return { branchIdsByChat, rootByChat };
}

/** Repairs a single branch link row against persisted messages and branches, or returns `null` if its message or chat branch is absent. 저장된 메시지와 분기를 기준으로 단일 분기 링크 행을 복구하며 메시지나 채팅 분기가 없으면 `null`을 반환한다. */
function normalizeLinkRow(
  row: BranchLink,
  existingMessages: ReadonlySet<string>,
  branchIdsByChat: ReadonlyMap<string, ReadonlySet<string>>,
  rootByChat: ReadonlyMap<string, string>,
): BranchLink | null {
  if (!existingMessages.has(pairKey(row.chatId, row.messageId))) return null;
  const hasOrigin = branchIdsByChat.get(row.chatId)?.has(row.originBranchId);
  const originBranchId = hasOrigin
    ? row.originBranchId
    : rootByChat.get(row.chatId);
  if (!originBranchId) return null;
  const candidateParent = existingChatMessageId(
    row.chatId,
    row.parentMessageId,
    existingMessages,
  );
  const parentMessageId =
    candidateParent && candidateParent !== row.messageId
      ? candidateParent
      : null;
  return {
    chatId: row.chatId,
    messageId: row.messageId,
    parentMessageId,
    originBranchId,
  };
}

/** Filters and repairs message branch links against persisted messages and branches. 저장된 메시지와 분기를 기준으로 메시지 분기 링크를 검증·복구한다. */
async function sanitizeLinks(
  trx: BranchWriteTrx,
  links: readonly BranchLink[],
): Promise<BranchLink[]> {
  const deduped = new Map<string, BranchLink>();
  for (const row of links) {
    deduped.set(pairKey(row.chatId, row.messageId), row);
  }
  const uniqueLinks = [...deduped.values()];
  const refs: MessageRef[] = [];
  for (const row of uniqueLinks) {
    refs.push({ chatId: row.chatId, messageId: row.messageId });
    const parentId = nonEmptyId(row.parentMessageId);
    if (parentId) refs.push({ chatId: row.chatId, messageId: parentId });
  }
  const [existingMessages, { branchIdsByChat, rootByChat }] = await Promise.all([
    loadExistingMessageKeys(trx, refs),
    loadPersistedBranches(
      trx,
      uniqueLinks.map((row) => row.chatId),
    ),
  ]);

  const sanitized: BranchLink[] = [];
  for (const row of uniqueLinks) {
    const normalized = normalizeLinkRow(
      row,
      existingMessages,
      branchIdsByChat,
      rootByChat,
    );
    if (normalized) sanitized.push(normalized);
  }
  return sanitized;
}

/** Writes ancestry without retaining the whole message graph. 전체 메시지 그래프를 보관하지 않고 상위 관계를 저장한다. */
export async function upsertLinks(
  trx: BranchWriteTrx,
  links: readonly BranchLink[],
): Promise<void> {
  const sanitized = await sanitizeLinks(trx, links);
  for (let i = 0; i < sanitized.length; i += 200) {
    await trx
      .insertInto("chat.message_branch_links")
      .values(
        sanitized.slice(i, i + 200).map((row) => ({
          chat_id: row.chatId,
          message_id: row.messageId,
          parent_message_id: row.parentMessageId,
          origin_branch_id: row.originBranchId,
        })),
      )
      .onConflict((oc) =>
        oc.columns(["chat_id", "message_id"]).doUpdateSet((eb) => ({
          parent_message_id: eb.ref("excluded.parent_message_id"),
          origin_branch_id: eb.ref("excluded.origin_branch_id"),
        })),
      )
      .execute();
  }
}
