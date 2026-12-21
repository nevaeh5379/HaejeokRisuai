import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{messageunixtimearray}}`.
 * `{{messageunixtimearray}}` CBS 함수입니다.
 */
export class MessageUnixTimeArrayCbsFunction extends CbsFunction {
  readonly name = "messageunixtimearray";
  readonly alias = ["message_unixtime_array"];
  readonly description = "Returns all message timestamps as a JSON array of unix timestamps (in milliseconds). Messages without timestamps show as 0.\n\nUsage:: {{messageunixtimearray}}";

  /**
   * Runs `{{messageunixtimearray}}` and returns the result.
   * `{{messageunixtimearray}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const { chat } = ctx.getRoom(matcherArg);
      if (!chat) return ctx.makeArray([]);
      return ctx.makeArray(
        chat.message.map((f) => {
          return `${f.time ?? 0}`;
        }),
      );
    }
}
