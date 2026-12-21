import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{setvar}}`.
 * `{{setvar}}` CBS 함수입니다.
 */
export class SetVarCbsFunction extends CbsFunction {
  readonly name = "setvar";
  readonly alias = [];
  readonly description = "Sets a persistent chat variable to the specified value. Chat variables are saved with the chat and persist between sessions. Only executes when runVar is true.\n\nUsage:: {{setvar::variableName::value}}";

  /**
   * Runs `{{setvar}}` and returns the result.
   * `{{setvar}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      if (matcherArg.rmVar) return "";

      if (matcherArg.runVar) {
        ctx.setChatVar(args[0], args[1], matcherArg.chatTarget);
        return "";
      }
      return null;
    }
}
