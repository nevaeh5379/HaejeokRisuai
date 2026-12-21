import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{setdefaultvar}}`.
 * `{{setdefaultvar}}` CBS 함수입니다.
 */
export class SetDefaultVarCbsFunction extends CbsFunction {
  readonly name = "setdefaultvar";
  readonly alias = [];
  readonly description = "Sets a chat variable to the specified value only if the variable doesn't already exist or is empty. Used for setting default values. Only executes when runVar is true.\n\nUsage:: {{setdefaultvar::variableName::defaultValue}}";

  /**
   * Runs `{{setdefaultvar}}` and returns the result.
   * `{{setdefaultvar}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      if (matcherArg.rmVar) return "";

      if (matcherArg.runVar) {
        const currentValue = ctx.getChatVar(args[0], matcherArg.chatTarget);
        if (!currentValue || currentValue === "null") {
          ctx.setChatVar(args[0], args[1], matcherArg.chatTarget);
        }

        return "";
      }
      return null;
    }
}
