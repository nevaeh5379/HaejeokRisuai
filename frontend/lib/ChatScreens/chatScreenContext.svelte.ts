import { getContext, setContext } from "svelte";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";

const CHAT_SCREEN_CONTEXT_KEY = Symbol("risuai-chat-screen-context");

/**
 * Reactive read-only view of the active character and chat already fetched by
 * `DefaultChatScreen.svelte`, shared with child `Chat.svelte` and `ChatBody.svelte`
 * instances to avoid N duplicate SQL queries per rendered message.
 * `DefaultChatScreen.svelte`가 이미 조회한 활성 캐릭터·채팅의 읽기 전용 반응형 뷰로,
 * 하위 `Chat.svelte` 및 `ChatBody.svelte`가 메시지당 중복 SQL 쿼리를 만들지 않도록 공유합니다.
 */
export interface ChatScreenSharedContext {
  readonly character: CharacterFields | null;
  readonly chat: ChatFields | null;
}

/**
 * Registers the shared chat screen context for descendant components.
 * 하위 컴포넌트가 사용할 공유 채팅 화면 컨텍스트를 등록합니다.
 *
 * @param context - Reactive getters exposing the active character and chat. 활성 캐릭터와 채팅을 노출하는 반응형 게터입니다.
 */
export function setChatScreenContext(context: ChatScreenSharedContext): void {
  setContext(CHAT_SCREEN_CONTEXT_KEY, context);
}

/**
 * Retrieves the shared chat screen context when rendered inside `DefaultChatScreen.svelte`,
 * or `null` when mounted standalone.
 * `DefaultChatScreen.svelte` 내부에서 렌더링될 때 공유 채팅 화면 컨텍스트를 반환하며,
 * 단독 마운트된 경우 `null`을 반환합니다.
 *
 * @returns Shared context or `null`. 공유 컨텍스트 또는 `null`입니다.
 */
export function getChatScreenContext(): ChatScreenSharedContext | null {
  return (
    getContext<ChatScreenSharedContext | undefined>(CHAT_SCREEN_CONTEXT_KEY) ??
    null
  );
}
