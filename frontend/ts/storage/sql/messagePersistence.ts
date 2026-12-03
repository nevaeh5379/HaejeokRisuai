import { v4 as uuidv4 } from "uuid";
import type {
  ChatState as Chat,
  Message,
} from "@risuai/protocol/domain/database.ts";
import { getSqlStorage } from "./sqlStorageFactory";
import {
  charactersState,
  flushPendingCharacterWrites,
  scheduleChatSave,
  syncChatManifestToStorage,
} from "./characterStorage.svelte";

function findChatAcrossCharacters(chatId: string): Chat | undefined {
  for (const char of charactersState.list) {
    const found = char.chats?.find((c) => c?.id === chatId);
    if (found) return found as Chat;
  }
  return undefined;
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
 * @param characterId - Owning character identifier.
 * @param chats - Chat ID and message list pairs to persist.
 */
export async function persistNewChatsMessages(
  characterId: string,
  chats: Array<{ chatId: string; messages: Message[] }>,
): Promise<void> {
  if (chats.length === 0) return;

  for (const { chatId } of chats) scheduleChatSave(chatId);
  await syncChatManifestToStorage(characterId);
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
  const chat = findChatAcrossCharacters(chatId);
  if (chat) {
    chat.message ??= [];
    const existingIndex = chat.message.findIndex(
      (m) => m.chatId === message.chatId,
    );
    if (existingIndex >= 0) chat.message[existingIndex] = message;
    else chat.message.push(message);
  }

  try {
    const messages = chat?.message ?? [message];
    const msgIndex = messages.findIndex((m) => m.chatId === message.chatId);
    const position =
      (chat?.messagesFullyLoaded === false ? (chat?.messageOffset ?? 0) : 0) +
      (msgIndex >= 0 ? msgIndex : messages.length - 1);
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
  const chat = findChatAcrossCharacters(chatId);
  const allMessages = chat?.message ?? msgs;
  const baseOffset =
    chat?.messagesFullyLoaded === false ? (chat?.messageOffset ?? 0) : 0;

  const currentIds = new Set<string>();
  const upserts = msgs.map((m) => {
    m.chatId ||= uuidv4();
    currentIds.add(m.chatId);
    const idx = allMessages.findIndex((item) => item.chatId === m.chatId);
    const position = baseOffset + (idx >= 0 ? idx : allMessages.length - 1);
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
 * Deletes a single message directly through {@link ISqlStorage.message.delete}.
 *
 * @param chatId - Owning chat identifier.
 * @param messageId - Message identifier to delete.
 */
export async function deleteChatMessage(
  chatId: string,
  messageId: string,
): Promise<void> {
  const chat = findChatAcrossCharacters(chatId);
  if (chat?.message) {
    const beforeLen = chat.message.length;
    chat.message = chat.message.filter((m) => m.chatId !== messageId);
    const deletedCount = beforeLen - chat.message.length;
    if (deletedCount > 0 && typeof chat.messageTotal === "number") {
      chat.messageTotal = Math.max(0, chat.messageTotal - deletedCount);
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
  const chat = findChatAcrossCharacters(chatId);
  if (chat?.message) {
    const beforeLen = chat.message.length;
    chat.message = chat.message.filter(
      (m) => !m.chatId || !idSet.has(m.chatId),
    );
    const deletedCount = beforeLen - chat.message.length;
    if (deletedCount > 0 && typeof chat.messageTotal === "number") {
      chat.messageTotal = Math.max(0, chat.messageTotal - deletedCount);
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
