import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{settempvar}}`.
 * `{{settempvar}}` CBS 함수입니다.
 */
export class SetTempVarCbsFunction extends CbsFunction {
  readonly name = "settempvar";
  readonly alias = [];
  readonly description = "Sets a temporary variable to the specified value. Temporary variables only exist during current script execution. Always returns empty string.\n\nUsage:: {{settempvar::variableName::value}}";

  /**
   * Runs `{{settempvar}}` and returns the result.
   * `{{settempvar}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args, vars]: CbsExecuteParams): RegisterCallbackResult {
      const nextVars = vars ?? {};
      nextVars[args[0]] = args[1];
      return {
        text: "",
        var: nextVars,
      };
    }
}
