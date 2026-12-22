import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { activeSelection } from "./activeSelection.svelte";
import { SqlReadCache } from "./sqlReadCache";
import type { SqlQuerySharedCache } from "./sqlQuery.svelte";
import { onStorageChanged } from "./storageEvents.svelte";

export const activeCharacterQueryCache = new SqlReadCache<
  string,
  CharacterFields | null
>({ maxEntries: 4 });
export const activeChatQueryCache = new SqlReadCache<string, ChatFields | null>({
  maxEntries: 4,
});
export const messagesQueryCache = new SqlReadCache<string, Message[]>({
  maxEntries: 2,
});

onStorageChanged("character", () => {
  activeCharacterQueryCache.invalidatePrefix("character:");
});
onStorageChanged("chat", () => {
  activeChatQueryCache.invalidatePrefix("chat:");
  messagesQueryCache.invalidatePrefix("chat:");
});
onStorageChanged("message", () => {
  messagesQueryCache.invalidatePrefix("message:");
});
onStorageChanged("branch", () => {
  messagesQueryCache.invalidatePrefix("branch:");
});

/**
 * Builds shared cache options for the active character query.
 * 활성 캐릭터 조회용 공유 캐시 옵션을 구성함.
 *
 * @returns Shared cache adapter for the active character. 활성 캐릭터용 공유 캐시 어댑터.
 */
export function activeCharacterSqlCache(): SqlQuerySharedCache<CharacterFields | null> {
  return {
    store: activeCharacterQueryCache,
    key: () => activeSelection.chaId ?? "",
    tags: () => [`character:${activeSelection.chaId ?? ""}`],
  };
}

/**
 * Builds shared cache options for the active chat query.
 * 활성 채팅 조회용 공유 캐시 옵션을 구성함.
 *
 * @returns Shared cache adapter for the active chat. 활성 채팅용 공유 캐시 어댑터.
 */
export function activeChatSqlCache(): SqlQuerySharedCache<ChatFields | null> {
  return {
    store: activeChatQueryCache,
    key: () => activeSelection.chatId ?? "",
    tags: () => [`chat:${activeSelection.chatId ?? ""}`],
  };
}

/**
 * Builds shared cache options for the active chat message list query.
 * 활성 채팅 메시지 목록 조회용 공유 캐시 옵션을 구성함.
 *
 * @returns Shared cache adapter for messages. 메시지용 공유 캐시 어댑터.
 */
export function messagesSqlCache(): SqlQuerySharedCache<Message[]> {
  return {
    store: messagesQueryCache,
    key: () => activeSelection.chatId ?? "",
    tags: () => {
      const chatId = activeSelection.chatId ?? "";
      return [`chat:${chatId}`, `message:${chatId}`, `branch:${chatId}`];
    },
  };
}
