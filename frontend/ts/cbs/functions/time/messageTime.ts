import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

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
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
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
