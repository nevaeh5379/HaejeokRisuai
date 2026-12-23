import { getContext, setContext } from "svelte";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { ChatAppSettings, ChatBodyAppSettings } from "./chatHelpers";

const CHAT_SCREEN_CONTEXT_KEY = Symbol("risuai-chat-screen-context");

/**
 * Reactive read-only view of the active character, chat, and shared settings
 * already fetched by `DefaultChatScreen.svelte`, shared with child `Chat.svelte`
 * and `ChatBody.svelte` instances to avoid N duplicate SQL queries per rendered
 * message.
 * `DefaultChatScreen.svelte`가 이미 조회한 활성 캐릭터·채팅·공유 설정의 읽기
 * 전용 반응형 뷰. 하위 `Chat.svelte` 및 `ChatBody.svelte`가 메시지당 중복 SQL
 * 쿼리를 만들지 않도록 공유함.
 */
export interface ChatScreenSharedContext {
  readonly character: CharacterFields | null;
  readonly chat: ChatFields | null;
  readonly chatSettings: ChatAppSettings;
  readonly chatBodySettings: ChatBodyAppSettings;
}

/**
 * Registers the shared chat screen context for descendant components.
 * 하위 컴포넌트가 사용할 공유 채팅 화면 컨텍스트를 등록함.
 *
 * @param context - Reactive getters exposing the active character and chat. 활성 캐릭터와 채팅을 노출하는 반응형 게터.
 */
export function setChatScreenContext(context: ChatScreenSharedContext): void {
  setContext(CHAT_SCREEN_CONTEXT_KEY, context);
}

/**
 * Retrieves the shared chat screen context when rendered inside `DefaultChatScreen.svelte`,
 * or `null` when mounted standalone.
 * `DefaultChatScreen.svelte` 내부에서 렌더링될 때 공유 채팅 화면 컨텍스트를 반환하며,
 * 단독 마운트된 경우 `null`을 반환함.
 *
 * @returns Shared context or `null`. 공유 컨텍스트 또는 `null`.
 */
export function getChatScreenContext(): ChatScreenSharedContext | null {
  return (
    getContext<ChatScreenSharedContext | undefined>(CHAT_SCREEN_CONTEXT_KEY) ??
    null
  );
}
