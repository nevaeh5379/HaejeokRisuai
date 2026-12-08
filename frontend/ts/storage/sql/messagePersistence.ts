import { v4 as uuidv4 } from "uuid";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { getSqlStorage } from "./sqlStorageFactory";
import {
  activeCharacterState,
  flushPendingCharacterWrites,
} from "./activeCharacter.svelte";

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

  await flushPendingCharacterWrites();

  const nonEmptyChats = chats.filter(({ messages }) => messages.length > 0);
  if (nonEmptyChats.length === 0) return;

  const storage = await getSqlStorage();
  for (const { chatId, messages } of nonEmptyChats) {
    const usedIds = new Set<string>();
    for (let position = 0; position < messages.length; position++) {
      const message = messages[position];
      let messageId = message.chatId;
      if (!messageId || usedIds.has(messageId)) {
        do messageId = uuidv4();
        while (usedIds.has(messageId));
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
  const isActive = activeCharacterState.activeChatId === chatId;
  let position = 0;

  if (isActive) {
    const existingIndex = activeCharacterState.messages.findIndex(
      (m) => m.chatId === message.chatId,
    );
    if (existingIndex >= 0) {
      activeCharacterState.messages[existingIndex] = message;
      position = activeCharacterState.messageOffset + existingIndex;
    } else {
      activeCharacterState.messages.push(message);
      activeCharacterState.messageTotal += 1;
      position =
        activeCharacterState.messageOffset +
        activeCharacterState.messages.length -
        1;
    }
  } else {
    try {
      const storage = await getSqlStorage();
      const existing = await storage.message.list(chatId, { mode: "full" });
      const idx = existing.findIndex((m) => m.chatId === message.chatId);
      position = idx >= 0 ? idx : existing.length;
    } catch {
      position = 0;
    }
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
export async function commitChatMessages(
  chatId: string,
  msgs: Message[],
  previousMessageIds: string[] = [],
  requireDurable = false,
): Promise<void> {
  const isActive = activeCharacterState.activeChatId === chatId;
  const allMessages = isActive ? activeCharacterState.messages : msgs;
  const baseOffset =
    isActive && !activeCharacterState.messagesFullyLoaded
      ? activeCharacterState.messageOffset
      : 0;

  const currentIds = new Set<string>();
  const upserts = msgs.map((m, fallbackIdx) => {
    m.chatId ||= uuidv4();
    currentIds.add(m.chatId);
    const idx = allMessages.findIndex((item) => item.chatId === m.chatId);
    const position = baseOffset + (idx >= 0 ? idx : fallbackIdx);
    return { message: m, position };
  });
  const removedIds = previousMessageIds.filter((id) => !currentIds.has(id));

  try {
    const storage = await getSqlStorage();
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
): Map<string, unknown> {
  const snapshot = new Map<string, unknown>();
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
  snapshot: Map<string, unknown>,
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
  if (activeCharacterState.activeChatId === chatId) {
    const beforeLen = activeCharacterState.messages.length;
    activeCharacterState.messages = activeCharacterState.messages.filter(
      (m) => m.chatId !== messageId,
    );
    const deletedCount = beforeLen - activeCharacterState.messages.length;
    if (deletedCount > 0) {
      activeCharacterState.messageTotal = Math.max(
        0,
        activeCharacterState.messageTotal - deletedCount,
      );
    }
  }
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
  if (!messageIds || messageIds.length === 0) return;
  const idSet = new Set(messageIds);
  if (activeCharacterState.activeChatId === chatId) {
    const beforeLen = activeCharacterState.messages.length;
    activeCharacterState.messages = activeCharacterState.messages.filter(
      (m) => !m.chatId || !idSet.has(m.chatId),
    );
    const deletedCount = beforeLen - activeCharacterState.messages.length;
    if (deletedCount > 0) {
      activeCharacterState.messageTotal = Math.max(
        0,
        activeCharacterState.messageTotal - deletedCount,
      );
    }
  }
  try {
    const storage = await getSqlStorage();
    for (const id of messageIds) {
      await storage.message.delete(chatId, id);
    }
  } catch (error) {
    console.error("[messagePersistence] Failed to delete messages:", error);
  }
}
