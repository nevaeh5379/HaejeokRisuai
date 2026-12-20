import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{idleduration}}`.
 * `{{idleduration}}` CBS 함수입니다.
 */
export class IdleDurationCbsFunction extends CbsFunction {
  readonly name = "idleduration";
  readonly alias = ["idle_duration"];
  readonly description = 'Returns time duration since the last message in the chat in HH:MM:SS format. Calculates from current time to last message timestamp. Returns "00:00:00" in tokenization mode or error for missing timestamps.\n\nUsage:: {{idleduration}}';

  /**
   * Runs `{{idleduration}}` and returns the result.
   * `{{idleduration}}`을 실행해 결과를 반환합니다.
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

      const { chat } = ctx.getRoom(matcherArg);
      const messages = chat?.message ?? [];
      if (messages.length === 0) return `00:00:00`;

      const lastMessage = messages[messages.length - 1];

      if (!lastMessage.time) {
        return "[Cannot get time, message was sent in older version]";
      }

      const now = new Date();

      const duration = now.getTime() - lastMessage.time;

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
