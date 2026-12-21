import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{user}}`.
 * `{{user}}` CBS 함수입니다.
 */
export class UserCbsFunction extends CbsFunction {
  readonly name = "user";
  readonly alias = [];
  readonly description = 'Returns the current user\'s name as set in user settings. In consistent character mode, returns "username".\n\nUsage:: {{user}}';

  /**
   * Runs `{{user}}` and returns the result.
   * `{{user}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      if (matcherArg.consistantChar) return "username";

      return ctx.getUserName(matcherArg.chatTarget);
    }
}
