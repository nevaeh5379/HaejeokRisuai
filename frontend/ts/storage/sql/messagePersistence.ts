import { v4 as uuidv4 } from "uuid";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { getSqlStorage } from "./sqlStorageFactory";
import { batchStorageNotifications } from "./storageEvents.svelte";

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
 * Persists a batch of message updates and deletions directly through {@link ISqlStorage.message}.
 *
 * @param chatId - Owning chat identifier.
 * @param msgs - Messages to upsert.
 * @param previousMessageIds - Earlier message IDs used to detect removed messages.
 * @param requireDurable - Rethrows errors when callers require confirmed persistence.
 */
function collectCurrentMessageIds(msgs: Message[]): Set<string> {
  const currentIds = new Set<string>();
  for (const message of msgs) {
    const id = (message.chatId ||= uuidv4());
    currentIds.add(id);
  }
  return currentIds;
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
  hasRemovals: boolean,
): Map<string, number> {
  const positionById = new Map<string, number>();
  const coversExisting =
    existing.length > 0 &&
    existing.every((item) => existingItemCovered(item, currentIds));
  const useIncomingOrder = coversExisting || hasRemovals;
  const source = useIncomingOrder ? msgs : existing;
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
  useIncomingOrder: boolean,
): Array<{ message: Message; position: number }> {
  let nextPosition = existingLength;
  return msgs.map((message, index) => {
    const id = (message.chatId ||= uuidv4());
    if (useIncomingOrder) {
      positionById.set(id, index);
      return { message, position: index };
    }
    let position = positionById.get(id);
    if (position === undefined) {
      position = nextPosition++;
      positionById.set(id, position);
    }
    return { message, position };
  });
}

/**
 * Checks whether an existing persisted message already matches the incoming
 * message and target position so unchanged rows skip redundant SQL writes.
 * 이미 저장된 메시지가 입력 메시지 및 목표 위치와 완전히 일치하는지 확인해
 * 변경 없는 행의 불필요한 SQL 쓰기를 건너뜀.
 */
function isPersistedMessageUnchanged(
  existing: { message: Message; position: number } | undefined,
  nextMessage: Message,
  nextPosition: number,
): boolean {
  if (!existing || existing.position !== nextPosition) return false;
  if (
    existing.message.data !== nextMessage.data ||
    existing.message.role !== nextMessage.role ||
    existing.message.saying !== nextMessage.saying ||
    existing.message.name !== nextMessage.name ||
    existing.message.time !== nextMessage.time ||
    existing.message.disabled !== nextMessage.disabled ||
    existing.message.isComment !== nextMessage.isComment
  ) {
    return false;
  }
  return JSON.stringify(existing.message) === JSON.stringify(nextMessage);
}

export async function commitChatMessages(
  chatId: string,
  msgs: Message[],
  previousMessageIds: string[] = [],
  requireDurable = false,
): Promise<void> {
  const currentIds = collectCurrentMessageIds(msgs);
  try {
    const storage = await getSqlStorage();
    const existing = await storage.message.list(chatId, { mode: "full" });
    const existingById = new Map<string, { message: Message; position: number }>();
    for (let index = 0; index < existing.length; index++) {
      const id = existing[index].chatId;
      if (id) existingById.set(id, { message: existing[index], position: index });
    }
    const removedIds = previousMessageIds.filter((id) => !currentIds.has(id));
    const hasRemovals = removedIds.length > 0;
    const coversExisting =
      existing.length > 0 &&
      existing.every((item) => existingItemCovered(item, currentIds));
    const useIncomingOrder = coversExisting || hasRemovals;
    const positionById = buildPositionById(
      msgs,
      existing,
      currentIds,
      hasRemovals,
    );
    const upserts = buildMessageUpserts(
      msgs,
      positionById,
      existing.length,
      useIncomingOrder,
    );
    const changedUpserts = upserts.filter(({ message, position }) => {
      const id = message.chatId;
      return !id || !isPersistedMessageUnchanged(existingById.get(id), message, position);
    });
    if (removedIds.length === 0 && changedUpserts.length === 0) return;

    await batchStorageNotifications(async () => {
      for (const removedId of removedIds) {
        await storage.message.delete(chatId, removedId);
      }
      for (const { message, position } of changedUpserts) {
        await storage.message.save(chatId, { ...message, position });
      }
    });
  } catch (error) {
    console.error("[messagePersistence] Failed to commit messages:", error);
    if (requireDurable) throw error;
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
  const previousIds = [...snapshot.keys()];
  const removedIds = previousIds.filter((id) => !currentIds.has(id));
  if (changed.length === 0 && removedIds.length === 0) return;

  const hasAdditions = changed.some(
    (message) => !message.chatId || !snapshot.has(message.chatId),
  );
  if (removedIds.length > 0 || hasAdditions) {
    await commitChatMessages(chatId, msgs, previousIds);
    return;
  }

  await commitChatMessages(chatId, changed, []);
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
