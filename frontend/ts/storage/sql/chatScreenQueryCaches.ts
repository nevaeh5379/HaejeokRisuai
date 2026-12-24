import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { SqlMessagePage } from "@risuai/storage-core/sqlStorage";
import {
  CHAT_BODY_SETTINGS_KEYS,
  CHAT_SETTINGS_KEYS,
  type ChatBodySettingKey,
  type ChatSettingKey,
} from "src/lib/ChatScreens/chatHelpers";
import { activeSelection } from "./activeSelection.svelte";
import { SqlReadCache } from "./sqlReadCache";
import type { SqlQuerySharedCache } from "./sqlQuery.svelte";
import {
  onStorageChanged,
  trackSettingKeys,
} from "./storageEvents.svelte";

/** Cached user persona display snapshot scoped to a chat room. */
/** 특정 채팅방 범위에 캐시된 사용자 페르소나 표시 스냅샷. */
export interface CachedUserPersona {
  chatId: string | null;
  currentUsername: string;
  personaPrompt: string;
  userIconPortrait: boolean;
  userIcon: string;
}

/** Shared chat settings subset cached for `DefaultChatScreen`. */
/** `DefaultChatScreen`용으로 캐시된 공유 채팅 설정 부분집합. */
export type SharedChatSettingsRecord = Partial<
  Pick<SettingFields, ChatSettingKey | ChatBodySettingKey>
>;

const SHARED_CHAT_SETTINGS_KEYS = [
  ...CHAT_SETTINGS_KEYS,
  ...CHAT_BODY_SETTINGS_KEYS,
] as const;

const SHARED_CHAT_SETTINGS_KEY_SET = new Set<string>(SHARED_CHAT_SETTINGS_KEYS);

export const activeCharacterQueryCache = new SqlReadCache<
  string,
  CharacterFields | null
>({ maxEntries: 4 });
export const activeChatQueryCache = new SqlReadCache<string, ChatFields | null>({
  maxEntries: 4,
});
export const messagesQueryCache = new SqlReadCache<string, SqlMessagePage>({
  maxEntries: 2,
});
export const userPersonaQueryCache = new SqlReadCache<
  string,
  CachedUserPersona
>({ maxEntries: 4 });
export const sharedChatSettingsQueryCache = new SqlReadCache<
  string,
  SharedChatSettingsRecord
>({ maxEntries: 1 });

onStorageChanged("character", () => {
  activeCharacterQueryCache.invalidatePrefix("character:");
});
onStorageChanged("chat", () => {
  activeChatQueryCache.invalidatePrefix("chat:");
  messagesQueryCache.invalidatePrefix("chat:");
  userPersonaQueryCache.invalidatePrefix("chat:");
});
onStorageChanged("message", () => {
  messagesQueryCache.invalidatePrefix("message:");
});
onStorageChanged("branch", () => {
  activeChatQueryCache.invalidatePrefix("chat:");
  messagesQueryCache.invalidatePrefix("branch:");
});
onStorageChanged("persona", () => {
  userPersonaQueryCache.invalidatePrefix("persona:");
});
onStorageChanged("setting", (changedKey) => {
  if (!changedKey || SHARED_CHAT_SETTINGS_KEY_SET.has(changedKey)) {
    sharedChatSettingsQueryCache.invalidatePrefix("setting:");
  }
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
 * Builds shared cache options for the active chat paged message query.
 * 활성 채팅 페이지 단위 메시지 조회용 공유 캐시 옵션을 구성함.
 *
 * @param getWindowKey - Returns the current page window key (e.g. limit or "full"). 현재 페이지 창 키(예: limit 또는 "full")를 반환하는 함수.
 * @returns Shared cache adapter for paged messages. 페이지 단위 메시지용 공유 캐시 어댑터.
 */
export function messagesSqlCache(
  getWindowKey: () => string = () => "full",
): SqlQuerySharedCache<SqlMessagePage> {
  return {
    store: messagesQueryCache,
    key: () => `${activeSelection.chatId ?? ""}:${getWindowKey()}`,
    tags: () => {
      const chatId = activeSelection.chatId ?? "";
      return [`chat:${chatId}`, `message:${chatId}`, `branch:${chatId}`];
    },
  };
}

/**
 * Builds shared cache options for the active chat user persona query.
 * 활성 채팅의 사용자 페르소나 조회용 공유 캐시 옵션을 구성함.
 *
 * @returns Shared cache adapter for user persona display fields. 사용자 페르소나 표시 필드용 공유 캐시 어댑터.
 */
export function userPersonaSqlCache(): SqlQuerySharedCache<CachedUserPersona> {
  return {
    store: userPersonaQueryCache,
    key: () => activeSelection.chatId ?? "",
    tags: () => {
      const chatId = activeSelection.chatId ?? "";
      return [`chat:${chatId}`, "persona:active"];
    },
  };
}

/**
 * Builds shared cache options for shared chat and chat-body settings.
 * Subscribes to the shared setting keys inside `key()` so cache hits still
 * track fine-grained setting invalidations without re-running on unrelated keys.
 * 공유 채팅 및 채팅 본문 설정 조회용 공유 캐시 옵션을 구성함.
 * 캐시 히트 시에도 무관한 키 변경으로 재실행되지 않으면서 해당 설정 키의
 * 세밀한 무효화를 추적하도록 `key()` 내부에서 구독함.
 *
 * @returns Shared cache adapter for shared chat settings. 공유 채팅 설정용 공유 캐시 어댑터.
 */
export function sharedChatSettingsSqlCache(): SqlQuerySharedCache<SharedChatSettingsRecord> {
  return {
    store: sharedChatSettingsQueryCache,
    key: () => {
      trackSettingKeys(SHARED_CHAT_SETTINGS_KEYS);
      return "shared-chat-settings";
    },
    tags: () => ["setting:shared-chat"],
  };
}
