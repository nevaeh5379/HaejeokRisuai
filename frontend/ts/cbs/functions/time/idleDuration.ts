import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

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
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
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
