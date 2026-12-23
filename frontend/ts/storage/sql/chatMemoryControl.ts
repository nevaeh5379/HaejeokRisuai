import { activeSelection } from "./activeSelection.svelte";

type ChatCompactionHandler = (chatId: string) => void;

let inactiveReleaseGeneration = 0;
const compactionHandlers = new Set<ChatCompactionHandler>();

/**
 * Registers a handler invoked when resident chat messages should be compacted.
 * Returns an unsubscribe function that removes the handler on unmount.
 * 메모리에 상주한 채팅 메시지를 압축해야 할 때 호출될 핸들러를 등록함.
 * 언마운트 시 핸들러를 해제하는 함수를 반환함.
 *
 * @param handler - Compaction callback receiving the target chat ID. 대상 채팅 ID를 받는 압축 콜백.
 * @returns Cleanup function removing the registered handler. 등록된 핸들러를 제거하는 정리 함수.
 */
export function registerChatCompactionHandler(
  handler: ChatCompactionHandler,
): () => void {
  compactionHandlers.add(handler);
  return () => {
    compactionHandlers.delete(handler);
  };
}

/**
 * Cancels any idle eviction work scheduled during a previous character/chat transition.
 * 이전 캐릭터·채팅 전환 중 예약된 유휴 해제 작업을 취소함.
 */
export function cancelInactiveChatMessageRelease(): void {
  inactiveReleaseGeneration += 1;
}

/**
 * Releases message arrays from inactive chats to keep memory usage bounded on
 * low-RAM devices (such as 4GB Android phones).
 * 저사양 기기(예: 4GB 안드로이드 폰)에서 메모리 사용량을 제한하기 위해
 * 비활성 채팅의 메시지 배열을 해제함.
 *
 * Under the active-only architecture, unselected chats are never retained in
 * memory; this trims the active window if the active chat is not protected.
 * 활성 전용 아키텍처에서는 선택되지 않은 채팅을 메모리에 유지하지 않으며,
 * 활성 채팅이 보호 대상이 아니면 활성 메시지 창을 축소함.
 *
 * @param getProtectedChatIds - Returns chat IDs that must remain resident. 메모리에 유지해야 할 채팅 ID 목록을 반환하는 함수.
 */
export function releaseInactiveChatMessages(
  getProtectedChatIds: () => Iterable<string>,
): void {
  const generation = ++inactiveReleaseGeneration;
  if (generation !== inactiveReleaseGeneration) return;
  const protectedIds = new Set(getProtectedChatIds());
  const activeChatId = activeSelection.chatId;
  if (activeChatId && !protectedIds.has(activeChatId)) {
    compactChatMessages(activeChatId);
  }
}

/**
 * Trims the active chat's resident message window down to the configured page window.
 * 활성 채팅의 메모리 상주 메시지 창을 설정된 페이지 창 크기로 축소함.
 *
 * @param chatId - Chat identifier to compact. 압축할 채팅 식별자.
 */
export function compactChatMessages(chatId: string): void {
  if (!chatId || activeSelection.chatId !== chatId) return;
  for (const handler of compactionHandlers) {
    handler(chatId);
  }
}

/**
 * No-op placeholder for symmetry with {@link compactChatMessages}.
 * {@link compactChatMessages}와의 대칭성을 위한 빈 자리표시자 함수.
 */
export function cancelChatMessageCompaction(_chatId: string): void {
  void _chatId;
}
