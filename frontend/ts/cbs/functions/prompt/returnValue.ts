import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{return}}`.
 * `{{return}}` CBS 함수입니다.
 */
export class ReturnValueCbsFunction extends CbsFunction {
  readonly name = "return";
  readonly alias = [];
  readonly description = "Sets the return value and immediately exits script execution. Used to return values from script functions. Sets internal __return__ and __force_return__ variables.\n\nUsage:: {{return::value}}";

  /**
   * Runs `{{return}}` and returns the result.
   * `{{return}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args, vars]: CbsExecuteParams): RegisterCallbackResult {
      const nextVars = vars ?? {};
      nextVars["__return__"] = args[0];
      nextVars["__force_return__"] = "1";
      return {
        text: "",
        var: nextVars,
      };
    }
}
