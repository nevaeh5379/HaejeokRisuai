import { v4 as uuidv4 } from "uuid";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { getSqlStorage } from "./sqlStorageFactory";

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
  const isNew = !message.chatId;
  message.chatId ||= uuidv4();
  try {
    const storage = await getSqlStorage();
    let position: number;
    if (isNew) {
      position = (await storage.message.page(chatId, undefined, 1)).total;
    } else {
      const existing = await storage.message.list(chatId, { mode: "full" });
      const idx = existing.findIndex((m) => m.chatId === message.chatId);
      position = idx >= 0 ? idx : existing.length;
    }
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
): Array<{ message: Message; position: number }> {
  let nextPosition = existingLength;
  return msgs.map((message) => {
    const id = (message.chatId ||= uuidv4());
    let position = positionById.get(id);
    if (position === undefined) {
      position = nextPosition++;
      positionById.set(id, position);
    }
    return { message, position };
  });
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
    const positionById = buildPositionById(msgs, existing, currentIds);
    const upserts = buildMessageUpserts(msgs, positionById, existing.length);
    const removedIds = previousMessageIds.filter((id) => !currentIds.has(id));

    for (const { message, position } of upserts) {
      await storage.message.save(chatId, { ...message, position });
    }
    for (const removedId of removedIds) {
      await storage.message.delete(chatId, removedId);
    }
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
