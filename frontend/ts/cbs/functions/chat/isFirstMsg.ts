import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{isfirstmsg}}`.
 * `{{isfirstmsg}}` CBS 함수입니다.
 */
export class IsFirstMsgCbsFunction extends CbsFunction {
  readonly name = "isfirstmsg";
  readonly alias = ["isfirstmsg", "isfirstmessage"];
  readonly description = 'Returns "1" if the current context is the first message/greeting, "0" otherwise. Checks the firstmsg condition flag.\n\nUsage:: {{isfirstmsg}}';

  /**
   * Runs `{{isfirstmsg}}` and returns the result.
   * `{{isfirstmsg}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      if (matcherArg.cbsConditions.firstmsg) return "1";

      return "0";
    }
}
