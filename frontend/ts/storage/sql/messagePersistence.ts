import { getLogger } from "@logtape/logtape";
import { v4 as uuidv4 } from "uuid";
import isEqual from "lodash/isEqual";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { createEmptySqlCommit } from "./sqlCommit";
import { commitSqlChanges } from "./sqlCommitCoordinator";
import { getSqlStorage } from "./sqlStorageFactory";

const logger = getLogger(["haejeok", "storage", "messagePersistence"]);

function generateUniqueMessageId(usedIds: Set<string>): string {
  let candidate = uuidv4();
  while (usedIds.has(candidate)) candidate = uuidv4();
  return candidate;
}

/**
 * Persists messages for a newly created chat directly through {@link ISqlStorage.message}.
 *
 * @param characterId - Owning character identifier.
 * @param chatId - Newly created chat identifier.
 * @param messages - Initial messages belonging to the chat.
 */
export async function persistNewChatMessages(
  characterId: string,
  chatId: string,
  messages: Message[],
): Promise<void> {
  await persistNewChatsMessages(characterId, [{ chatId, messages }]);
}

/**
 * Persists messages for one or more newly created chats directly through {@link ISqlStorage.message}.
 *
 * @param _characterId - Owning character identifier.
 * @param chats - Chat ID and message list pairs to persist.
 */
export async function persistNewChatsMessages(
  _characterId: string,
  chats: Array<{ chatId: string; messages: Message[] }>,
): Promise<void> {
  if (chats.length === 0) return;

  const nonEmptyChats = chats.filter(({ messages }) => messages.length > 0);
  if (nonEmptyChats.length === 0) return;

  const storage = await getSqlStorage();
  for (const { chatId, messages } of nonEmptyChats) {
    const usedIds = new Set<string>();
    for (let position = 0; position < messages.length; position++) {
      const message = messages[position];
      let messageId = message.chatId;
      if (!messageId || usedIds.has(messageId)) {
        messageId = generateUniqueMessageId(usedIds);
        message.chatId = messageId;
      }
      usedIds.add(messageId);
      await storage.message.save(chatId, { ...message, position });
    }
  }
}

/**
 * Appends or updates a single message in a chat directly through {@link ISqlStorage.message.save}.
 *
 * @param chatId - Owning chat identifier.
 * @param message - Message payload to append or update.
 */
export async function saveChatMessage(
  chatId: string,
  message: Message,
): Promise<void> {
  message.chatId ||= uuidv4();
  let position: number;

  try {
    const storage = await getSqlStorage();
    const existing = await storage.message.list(chatId, { mode: "full" });
    const idx = existing.findIndex((m) => m.chatId === message.chatId);
    position = idx >= 0 ? idx : existing.length;
  } catch {
    position = 0;
  }

  try {
    const storage = await getSqlStorage();
    await storage.message.save(chatId, { ...message, position });
  } catch (error) {
    console.error("[messagePersistence] Failed to save message:", error);
  }
}

/**
 * Assigns missing message identifiers and collects every current identifier.
 * 누락된 메시지 식별자를 부여하고 현재 메시지 식별자를 모두 수집함.
 *
 * @param msgs - Messages whose identifiers are collected. 식별자를 수집할 메시지.
 * @returns Set of current message identifiers. 현재 메시지 식별자 집합.
 */
function collectCurrentMessageIds(msgs: Message[]): Set<string> {
  const currentIds = new Set<string>();
  for (const message of msgs) {
    const id = (message.chatId ||= uuidv4());
    currentIds.add(id);
  }
  return currentIds;
}

/**
 * Compares the text fields of two messages.
 * 두 메시지의 텍스트 필드를 비교함.
 *
 * @param stored - Message loaded from storage. 저장소에서 불러온 메시지.
 * @param desired - Message to persist. 저장할 메시지.
 * @returns True when the text fields match. 텍스트 필드가 같으면 true.
 */
function messageTextMatches(stored: Message, desired: Message): boolean {
  return (
    stored.role === desired.role &&
    stored.data === desired.data &&
    stored.saying === desired.saying &&
    stored.chatId === desired.chatId &&
    stored.time === desired.time &&
    stored.name === desired.name
  );
}

/**
 * Compares the metadata fields of two messages.
 * 두 메시지의 메타데이터 필드를 비교함.
 *
 * @param stored - Message loaded from storage. 저장소에서 불러온 메시지.
 * @param desired - Message to persist. 저장할 메시지.
 * @returns True when the metadata fields match. 메타데이터 필드가 같으면 true.
 */
function messageMetadataMatches(stored: Message, desired: Message): boolean {
  return (
    stored.otherUser === desired.otherUser &&
    stored.disabled === desired.disabled &&
    stored.isComment === desired.isComment &&
    isEqual(stored.generationInfo, desired.generationInfo) &&
    isEqual(stored.promptInfo, desired.promptInfo) &&
    isEqual(stored.illustrations, desired.illustrations)
  );
}

/**
 * Compares the stored fields of two messages, ignoring storage-only fields.
 * 저장소 전용 필드를 제외하고 두 메시지의 저장 대상 필드를 비교함.
 *
 * @param stored - Message loaded from storage. 저장소에서 불러온 메시지.
 * @param desired - Message to persist. 저장할 메시지.
 * @returns True when both messages carry identical content. 두 메시지의 내용이 같으면 true.
 */
function messageContentMatches(stored: Message, desired: Message): boolean {
  return (
    messageTextMatches(stored, desired) &&
    messageMetadataMatches(stored, desired)
  );
}

/**
 * Checks whether desired messages match currently stored messages in order and content.
 * 원하는 메시지가 현재 저장된 메시지와 순서와 내용에서 일치하는지 확인함.
 *
 * @param existing - Messages currently stored in the chat. 채팅에 현재 저장된 메시지.
 * @param desired - Messages that should be stored. 저장되어야 할 메시지.
 * @returns True when no message persistence is needed. 메시지 저장이 필요 없으면 true.
 */
function messageListsEqual(
  existing: readonly Message[],
  desired: readonly Message[],
): boolean {
  if (existing.length !== desired.length) return false;
  for (let index = 0; index < desired.length; index++) {
    const stored = existing[index];
    const next = desired[index];
    if (!messageContentMatches(stored, next)) return false;
  }
  return true;
}

function existingItemCovered(
  item: Message,
  currentIds: Set<string>,
): boolean {
  return (
    typeof item.chatId === "string" &&
    item.chatId.length > 0 &&
    currentIds.has(item.chatId)
  );
}

function buildPositionById(
  msgs: Message[],
  existing: Message[],
  currentIds: Set<string>,
): Map<string, number> {
  const positionById = new Map<string, number>();
  const coversExisting =
    existing.length > 0 &&
    existing.every((item) => existingItemCovered(item, currentIds));
  const source = coversExisting ? msgs : existing;
  for (let index = 0; index < source.length; index++) {
    const id = source[index].chatId;
    if (id) positionById.set(id, index);
  }
  return positionById;
}

function buildMessageUpserts(
  msgs: Message[],
  positionById: Map<string, number>,
  existingLength: number,
): Array<{ id: string; message: Message; position: number }> {
  let nextPosition = existingLength;
  return msgs.map((message) => {
    const id = message.chatId ?? uuidv4();
    message.chatId = id;
    let position = positionById.get(id);
    if (position === undefined) {
      position = nextPosition++;
      positionById.set(id, position);
    }
    return { id, message, position };
  });
}

/**
 * Persists message upserts and deletions as one batched SQL commit, skipping
 * unchanged writes so storage invalidation events are not fired needlessly.
 * 변경 없는 쓰기를 건너뛰어 저장소 무효화 이벤트가 불필요하게 발생하지 않도록
 * 메시지 업서트와 삭제를 하나의 배치 SQL 커밋으로 영속화함.
 *
 * @param chatId - Owning chat identifier. 소유 채팅 식별자.
 * @param msgs - Messages that should be stored. 저장되어야 할 메시지.
 * @param previousMessageIds - Earlier message IDs used to detect removed messages. 삭제 감지에 사용할 이전 메시지 식별자.
 * @param requireDurable - Rethrows errors when callers require confirmed persistence. 호출자가 확실한 저장을 요구하면 오류를 다시 던짐.
 * @returns True when a commit was written. 커밋이 기록되었으면 true.
 */
export async function commitChatMessages(
  chatId: string,
  msgs: Message[],
  previousMessageIds: string[] = [],
  requireDurable = false,
): Promise<boolean> {
  const startedAt = performance.now();
  const currentIds = collectCurrentMessageIds(msgs);
  try {
    const storage = await getSqlStorage();
    const existing = await storage.message.list(chatId, { mode: "full" });
    const removedIds = previousMessageIds.filter((id) => !currentIds.has(id));
    if (removedIds.length === 0 && messageListsEqual(existing, msgs)) {
      logger.debug(
        "commitChatMessages skipped unchanged: {chatId} messages={count} ms={ms}",
        {
          chatId,
          count: msgs.length,
          ms: Math.round(performance.now() - startedAt),
        },
      );
      return false;
    }

    const positionById = buildPositionById(msgs, existing, currentIds);
    const upserts = buildMessageUpserts(msgs, positionById, existing.length);
    const commit = createEmptySqlCommit(storage.getRevision());
    for (const { id, message, position } of upserts) {
      commit.messages.push({
        id,
        chatId,
        position,
        data: { ...message, position },
      });
    }
    if (removedIds.length > 0) {
      commit.messageDeletes = [{ chatId, ids: removedIds }];
    }
    await commitSqlChanges(storage, commit);
    logger.debug(
      "commitChatMessages committed: {chatId} upserts={upserts} removed={removed} total={total} existing={existing} ms={ms}",
      {
        chatId,
        upserts: upserts.length,
        removed: removedIds.length,
        total: msgs.length,
        existing: existing.length,
        ms: Math.round(performance.now() - startedAt),
      },
    );
    return true;
  } catch (error) {
    console.error("[messagePersistence] Failed to commit messages:", error);
    if (requireDurable) throw error;
    return false;
  }
}

/**
 * Captures message bodies before a trigger or output listener may rewrite them.
 *
 * @param msgs - Messages currently held for the chat.
 * @returns Snapshot to hand to {@link commitTriggeredMessages}.
 */
export function snapshotTriggeredMessages(
  msgs: readonly Message[],
): Map<string, string> {
  const snapshot = new Map<string, string>();
  for (const message of msgs) {
    if (message.chatId) snapshot.set(message.chatId, message.data);
  }
  return snapshot;
}

/**
 * Persist what a trigger rewrote: rewritten bodies, appended messages and
 * removals. Untouched messages are never rewritten, so a generation without
 * trigger edits costs no message writes.
 *
 * @param chatId - Chat the trigger ran on.
 * @param snapshot - {@link snapshotTriggeredMessages} taken before the rewrite.
 * @param msgs - Messages the rewrite produced, already installed in state.
 */
export async function commitTriggeredMessages(
  chatId: string,
  snapshot: Map<string, string>,
  msgs: Message[],
): Promise<void> {
  const changed = msgs.filter(
    (message) =>
      !message.chatId ||
      !snapshot.has(message.chatId) ||
      message.data !== snapshot.get(message.chatId),
  );
  const currentIds = new Set(msgs.map((message) => message.chatId));
  const removedIds = [...snapshot.keys()].filter((id) => !currentIds.has(id));
  if (changed.length === 0 && removedIds.length === 0) return;

  await commitChatMessages(chatId, changed, removedIds);
}

/**
 * Deletes a single message directly through {@link ISqlStorage.message.delete}.
 *
 * @param chatId - Owning chat identifier.
 * @param messageId - Message identifier to delete.
 */
export async function deleteChatMessage(
  chatId: string,
  messageId: string,
): Promise<void> {
  try {
    const storage = await getSqlStorage();
    await storage.message.delete(chatId, messageId);
  } catch (error) {
    console.error("[messagePersistence] Failed to delete message:", error);
  }
}

/**
 * Deletes multiple messages directly through {@link ISqlStorage.message.delete}.
 *
 * @param chatId - Owning chat identifier.
 * @param messageIds - Message identifiers to delete.
 */
export async function deleteChatMessages(
  chatId: string,
  messageIds: string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  try {
    const storage = await getSqlStorage();
    for (const id of messageIds) {
      await storage.message.delete(chatId, id);
    }
  } catch (error) {
    console.error("[messagePersistence] Failed to delete messages:", error);
  }
}
