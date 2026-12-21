import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{tempvar}}`.
 * `{{tempvar}}` CBS 함수입니다.
 */
export class TempVarCbsFunction extends CbsFunction {
  readonly name = "tempvar";
  readonly alias = ["gettempvar"];
  readonly description = "Gets the value of a temporary variable by name. Temporary variables only exist during the current script execution. Returns empty string if variable doesn't exist.\n\nUsage:: {{tempvar::variableName}}";

  /**
   * Runs `{{tempvar}}` and returns the result.
   * `{{tempvar}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args, vars]: CbsExecuteParams): RegisterCallbackResult {
      const nextVars = vars ?? {};
      return {
        text: nextVars[args[0]] ?? "",
        var: nextVars,
      };
    }
}
