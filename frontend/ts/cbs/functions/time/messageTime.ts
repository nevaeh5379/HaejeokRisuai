import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{messagetime}}`.
 * `{{messagetime}}` CBS 함수입니다.
 */
export class MessageTimeCbsFunction extends CbsFunction {
  readonly name = "messagetime";
  readonly alias = ["message_time"];
  readonly description = 'Returns the time when the current message was sent in local time format (HH:MM:SS). Returns "00:00:00" in tokenization mode or error messages for old/invalid messages.\n\nUsage:: {{messagetime}}';

  /**
   * Runs `{{messagetime}}` and returns the result.
   * `{{messagetime}}`을 실행해 결과를 반환합니다.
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

      const { chat } = ctx.getRoom(matcherArg);
      const message = chat?.message[matcherArg.chatID];
      if (!message?.time) {
        return "[Cannot get time, message was sent in older version]";
      }

      const date = new Date(message.time);
      return date.toLocaleTimeString();
    }
}
