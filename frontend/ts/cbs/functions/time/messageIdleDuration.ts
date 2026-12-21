import type { Message } from "@risuai/protocol/domain/database.ts";
import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { ActiveChatView, RegisterCallbackResult } from "../../types";

/**
 * Finds the latest user message and the user message right before it.
 * 최신 사용자 메시지와 그 직전 사용자 메시지를 찾습니다.
 *
 * @param chat - Active chat view containing messages. 메시지를 담은 활성 채팅 뷰입니다.
 * @param fromIndex - Index to start scanning backwards from. 뒤로 스캔을 시작할 인덱스입니다.
 * @returns Latest user message and previous user message when found. 찾은 최신·이전 사용자 메시지입니다.
 */
function findUserMessagePair(
  chat: ActiveChatView,
  fromIndex: number,
): { message?: Message; previousMessage?: Message } {
  let pointer = fromIndex;
  let message: Message | undefined;
  let previousMessage: Message | undefined;
  while (pointer >= 0) {
    const candidate = chat.message.at(pointer);
    if (candidate?.role === "user") {
      if (!message) {
        message = candidate;
      } else {
        previousMessage = candidate;
        break;
      }
    }
    pointer--;
  }
  return { message, previousMessage };
}

/**
 * Formats a millisecond duration as `HH:MM:SS`.
 * 밀리초 단위 기간을 `HH:MM:SS` 형식으로 서식합니다.
 *
 * @param durationMs - Duration in milliseconds. 밀리초 단위 기간입니다.
 * @returns Formatted duration string. 서식된 기간 문자열입니다.
 */
function formatDuration(durationMs: number): string {
  let seconds = Math.floor(durationMs / 1000);
  let minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  seconds = seconds % 60;
  minutes = minutes % 60;
  return (
    hours.toString() +
    ":" +
    minutes.toString().padStart(2, "0") +
    ":" +
    seconds.toString().padStart(2, "0")
  );
}

/**
 * CBS function `{{messageidleduration}}`.
 * `{{messageidleduration}}` CBS 함수입니다.
 */
export class MessageIdleDurationCbsFunction extends CbsFunction {
  readonly name = "messageidleduration";
  readonly alias = ["message_idle_duration"];
  readonly description =
    "Returns time duration between the current and previous user messages in HH:MM:SS format. Requires valid message times. Returns error messages if no messages found or timestamps missing.\n\nUsage:: {{messageidleduration}}";

  /**
   * Runs `{{messageidleduration}}` and returns the result.
   * `{{messageidleduration}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
    if (matcherArg.tokenizeAccurate) return `00:00:00`;

    if (matcherArg.chatID === -1) return "[Cannot get time]";

    const { chat } = ctx.getRoom(matcherArg);
    if (!chat) return "[Cannot get time]";

    const { message, previousMessage } = findUserMessagePair(
      chat,
      matcherArg.chatID,
    );
    if (!message) return "[No user message found]";
    if (!previousMessage) return "[No previous user message found]";
    if (!message.time) {
      return "[Cannot get time, message was sent in older version]";
    }
    if (!previousMessage.time) {
      return "[Cannot get time, previous message was sent in older version]";
    }
    return formatDuration(message.time - previousMessage.time);
  }
}
