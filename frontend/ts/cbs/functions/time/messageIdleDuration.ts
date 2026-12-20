import type { Message } from "@risuai/protocol/domain/database.ts";
import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{messageidleduration}}`.
 * `{{messageidleduration}}` CBS 함수입니다.
 */
export class MessageIdleDurationCbsFunction extends CbsFunction {
  readonly name = "messageidleduration";
  readonly alias = ["message_idle_duration"];
  readonly description = "Returns time duration between the current and previous user messages in HH:MM:SS format. Requires valid message times. Returns error messages if no messages found or timestamps missing.\n\nUsage:: {{messageidleduration}}";

  /**
   * Runs `{{messageidleduration}}` and returns the result.
   * `{{messageidleduration}}`을 실행해 결과를 반환합니다.
   *
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param matcherArg - Current parser state and chat info. 현재 파서 상태와 채팅 정보입니다.
   * @param _args - Arguments passed after `::` (unused). `::` 뒤에 전달된 인자 목록입니다(미사용).
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    matcherArg: matcherArg,
    _args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      if (matcherArg.tokenizeAccurate) return `00:00:00`;

      if (matcherArg.chatID === -1) return "[Cannot get time]";

      const { room: selchar, chat } = ctx.getRoom(matcherArg);

      let pointer = matcherArg.chatID;
      let pointerMode: "findLast" | "findSecondLast" = "findLast";
      let message: Message | undefined;
      let previous_message: Message | undefined;
      if (!chat) return "[Cannot get time]";
      while (pointer >= 0) {
        if (chat.message[pointer]?.role === "user") {
          if (pointerMode === "findLast") {
            message = chat.message[pointer];
            pointerMode = "findSecondLast";
          } else {
            previous_message = chat.message[pointer];
            break;
          }
        }

        pointer--;
      }

      if (!message) return "[No user message found]";

      if (!previous_message) return "[No previous user message found]";

      if (!message.time) {
        return "[Cannot get time, message was sent in older version]";
      }

      if (!previous_message.time) {
        return "[Cannot get time, previous message was sent in older version]";
      }

      const duration = message.time - previous_message.time;
      let seconds = Math.floor(duration / 1000);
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
}
