import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{fixnum}}`.
 * `{{fixnum}}` CBS 함수입니다.
 */
export class FixNumCbsFunction extends CbsFunction {
  readonly name = "fixnum";
  readonly alias = ["fixnum", "fixnumber"];
  readonly description = "Rounds a number to the specified number of decimal places. Uses toFixed() method for consistent formatting.\n\nUsage:: {{fixnum::3.14159::2}} → 3.14";

  /**
   * Runs `{{fixnum}}` and returns the result.
   * `{{fixnum}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return Number(args[0]).toFixed(Number(args[1]));
    }
}
