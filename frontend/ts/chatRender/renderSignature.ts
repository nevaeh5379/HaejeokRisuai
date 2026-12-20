import type { Message } from "@risuai/protocol/domain/database.ts";
import isEqual from "lodash/isEqual";
import type { LoadWindow, RenderSignature } from "./types";

/**
 * Computes a stable render map key for a message in the chat list.
 * 채팅 목록에서 메시지의 안정적인 렌더 맵 키를 계산합니다.
 *
 * @param message - Message object. 메시지 객체입니다.
 * @param index - Zero-based index within the visible messages array. 표시 메시지 배열 내 0 기반 인덱스입니다.
 * @returns Stable key preferring `message.chatId`. `message.chatId`를 우선 사용하는 안정 키입니다.
 */
export function messageRenderKey(message: Message, index: number): string {
  return message.chatId ? `message:${message.chatId}` : `index:${index}`;
}

/**
 * Compares the identity fields (text, indexes, role, name) of two signatures.
 * 두 시그니처의 식별 필드(텍스트, 인덱스, 역할, 이름)를 비교합니다.
 *
 * @param left - Previously rendered signature. 이전에 렌더링된 시그니처입니다.
 * @param right - Next candidate signature. 다음 후보 시그니처입니다.
 * @returns `true` when all identity fields match. 모든 식별 필드가 일치하면 `true`입니다.
 */
function sameIdentityFields(
  left: RenderSignature,
  right: RenderSignature,
): boolean {
  return (
    left.data === right.data &&
    left.idx === right.idx &&
    left.scriptIdx === right.scriptIdx &&
    left.role === right.role &&
    left.name === right.name
  );
}

/**
 * Compares the display-state fields (flags, streaming, generation info) of two
 * signatures. 두 시그니처의 표시 상태 필드(플래그, 스트리밍, 생성 정보)를 비교합니다.
 *
 * @param left - Previously rendered signature. 이전에 렌더링된 시그니처입니다.
 * @param right - Next candidate signature. 다음 후보 시그니처입니다.
 * @returns `true` when all state fields match. 모든 상태 필드가 일치하면 `true`입니다.
 */
function sameStateFields(
  left: RenderSignature,
  right: RenderSignature,
): boolean {
  return (
    left.largePortrait === right.largePortrait &&
    left.disabled === right.disabled &&
    left.hideButtons === right.hideButtons &&
    left.isComment === right.isComment &&
    left.activeStreaming === right.activeStreaming &&
    left.rerollIcon === right.rerollIcon &&
    isEqual(left.generationInfo, right.generationInfo)
  );
}

/**
 * Compares two {@link RenderSignature} values for structural equality.
 * 두 {@link RenderSignature} 값의 구조적 동등성을 비교합니다.
 *
 * @param left - Previously rendered signature. 이전에 렌더링된 시그니처입니다.
 * @param right - Next candidate signature. 다음 후보 시그니처입니다.
 * @returns `true` when the existing `Chat` instance can be reused. 기존 `Chat` 인스턴스를 재사용할 수 있으면 `true`입니다.
 */
export function sameRenderSignature(
  left: RenderSignature,
  right: RenderSignature,
): boolean {
  return sameIdentityFields(left, right) && sameStateFields(left, right);
}

/**
 * Optional inputs controlling how the load window is resolved.
 * 로드 창 계산 방식을 제어하는 선택적 입력값입니다.
 */
export interface ResolveLoadWindowOptions {
  /** Maximum number of messages to render. 렌더링할 최대 메시지 수입니다. */
  loadPages?: number;
  /** Whether rendering starts from index 0. 인덱스 0부터 렌더링하는지 여부입니다. */
  renderFromBeginning: boolean;
  /** Whether chat action buttons are hidden. 채팅 액션 버튼 숨김 여부입니다. */
  hideButtons: boolean;
  /** Active folded anchor index, or `-1` when unfolded. 접힘 기준 인덱스이며 접히지 않았으면 `-1`입니다. */
  foldedIndex: number;
}

/**
 * Resolves the inclusive message index window to render in reverse order.
 * 역순으로 렌더링할 포함 메시지 인덱스 범위를 계산합니다.
 *
 * @param messageCount - Total count of messages in the current array. 현재 배열의 전체 메시지 수입니다.
 * @param options - Window resolution options. 창 계산 옵션입니다.
 * @returns Inclusive `[loadEnd, loadStart]` range. 포함 범위 `[loadEnd, loadStart]`입니다.
 */
export function resolveLoadWindow(
  messageCount: number,
  options: ResolveLoadWindowOptions,
): LoadWindow {
  const { loadPages, renderFromBeginning, hideButtons, foldedIndex } = options;
  const pageCount = loadPages ?? messageCount;
  let loadStart = messageCount - 1;
  let loadEnd = messageCount - pageCount;

  if (renderFromBeginning) {
    loadStart = Math.min(messageCount - 1, Math.max(0, pageCount - 1));
    loadEnd = 0;
  }

  if (!renderFromBeginning && !hideButtons && foldedIndex !== -1) {
    loadStart = foldedIndex;
    loadEnd = Math.max(0, foldedIndex - pageCount);
  }

  return { loadStart, loadEnd };
}
