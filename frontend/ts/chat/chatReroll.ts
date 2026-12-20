import type { Message } from "@risuai/protocol/domain/database.ts";

export interface RerollTarget {
  branchMessageIndex: number;
  responseMessageIndex: number | null;
}

/**
 * Scans forward from `from` for the first non-comment character response
 * before the next user message is reached.
 * `from`부터 다음 사용자 메시지까지 도달하기 전까지, 첫 번째 비-주석 캐릭터
 * 응답을 전방으로 탐색합니다.
 *
 * @param messages - Full chat message list. 전체 채팅 메시지 목록입니다.
 * @param from - Index to start scanning from. 스캔을 시작할 인덱스입니다.
 * @returns Index of the response message, or `null` when none exists. 응답
 *   메시지의 인덱스이며 없으면 `null`입니다.
 */
function findResponseIndexAfterUser(
  messages: Message[],
  from: number,
): number | null {
  for (let index = from; index < messages.length; index++) {
    const message = messages[index];
    if (message.role !== "char") break;
    if (!message.isComment) return index;
  }
  return null;
}

/**
 * Scans backward from `from` for the first non-comment user message that can
 * own a reroll branch.
 * 리롤 분기의 소유자가 될 수 있는 첫 번째 비-주석 사용자 메시지를 `from`부터
 * 후방으로 탐색합니다.
 *
 * @param messages - Full chat message list. 전체 채팅 메시지 목록입니다.
 * @param from - Index to start scanning from. 스캔을 시작할 인덱스입니다.
 * @returns Index of the user message, or `-1` when none exists. 사용자
 *   메시지의 인덱스이며 없으면 `-1`입니다.
 */
function findUserBranchIndex(messages: Message[], from: number): number {
  for (let index = from; index >= 0; index--) {
    const message = messages[index];
    if (message.role === "user" && !message.isComment) return index;
  }
  return -1;
}

export function resolveRerollTarget(
  messages: Message[],
  requestedIndex?: number,
): RerollTarget | null {
  if (messages.length === 0) return null;
  const targetIndex =
    requestedIndex === undefined
      ? messages.length - 1
      : Math.min(messages.length - 1, Math.max(0, requestedIndex));
  const target = messages[targetIndex];

  if (target.role === "user") {
    return {
      branchMessageIndex: targetIndex,
      responseMessageIndex: findResponseIndexAfterUser(
        messages,
        targetIndex + 1,
      ),
    };
  }

  const branchMessageIndex = findUserBranchIndex(messages, targetIndex - 1);
  if (branchMessageIndex < 0) return null;

  return { branchMessageIndex, responseMessageIndex: targetIndex };
}