import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  Message,
  StreamingDisplayOptimizationMode,
} from "@risuai/protocol/domain/database.ts";

/**
 * Mounted `Chat.svelte` component handle exposing imperative streaming updates.
 * 마운트된 `Chat.svelte` 컴포넌트 핸들로, 스트리밍 중 직접 갱신 메서드를 노출함.
 */
export interface ChatInstance {
  updateStreamingDisplay?: (state: {
    isOptimizedStreamingMessage: boolean;
    streamingOptimizationMode: StreamingDisplayOptimizationMode;
    rawStreamingText: string;
  }) => void;
}

/**
 * Structural snapshot of a rendered message used to decide whether its `Chat`
 * component must be remounted. Display-only reloads are intentionally excluded
 * so that `Chat` instances stay mounted and re-parse in place.
 *
 * `Chat` 컴포넌트를 재마운트해야 하는지 판단하기 위한 메시지 구조 스냅샷.
 * 단순 디스플레이 리로드는 의도적으로 제외해, `Chat` 인스턴스가 언마운트되지 않고
 * 제자리에서 재파싱되도록 유지함.
 */
export interface RenderSignature {
  data: string;
  idx: number;
  scriptIdx: number;
  role: string;
  name: string;
  largePortrait: boolean;
  disabled: Message["disabled"];
  hideButtons: boolean;
  isComment: boolean;
  activeStreaming: boolean;
  rerollIcon: boolean;
  generationInfo: Message["generationInfo"];
}

/**
 * Active rendered message entry tracked by {@link ChatListRenderer}.
 * {@link ChatListRenderer}가 추적하는 활성 렌더링 메시지 항목.
 */
export interface RenderEntry {
  signature: RenderSignature;
  mounted: object;
  instance: ChatInstance;
  element: HTMLDivElement;
  messageState: { value: Message };
}

/**
 * Inclusive message index range `[loadEnd, loadStart]` rendered in reverse order.
 * 역순으로 렌더링할 포함 인덱스 범위 `[loadEnd, loadStart]`.
 */
export interface LoadWindow {
  loadStart: number;
  loadEnd: number;
}

/**
 * Input parameters passed to {@link ChatListRenderer.sync}.
 * {@link ChatListRenderer.sync}에 전달되는 입력 매개변수.
 */
export interface ChatListSyncInput {
  messages: Message[];
  messageOffset?: number;
  totalMessageCount?: number;
  currentUsername: string;
  userIcon: string;
  loadPages?: number;
  userIconPortrait?: boolean;
  hideButtons: boolean;
  renderFromBeginning: boolean;
  onReroll: (messageIndex?: number) => void | Promise<void>;
  unReroll: (messageIndex?: number) => void | Promise<void>;
  character?: CharacterFields | null;
  chat?: Pick<
    ChatFields,
    "isStreaming" | "activeStreamingDisplayOptimizationMode"
  > | null;
  streamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode;
}
