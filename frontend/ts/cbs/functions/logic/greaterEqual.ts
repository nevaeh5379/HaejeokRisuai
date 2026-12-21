import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{greaterequal}}`.
 * `{{greaterequal}}` CBS 함수입니다.
 */
export class GreaterEqualCbsFunction extends CbsFunction {
  readonly name = "greaterequal";
  readonly alias = ["greater_equal"];
  readonly description = 'Compares two numeric values. Returns "1" if first number is greater than or equal to second, "0" otherwise. Converts arguments to numbers before comparison.\n\nUsage:: {{greaterequal::10::10}}';

  /**
   * Runs `{{greaterequal}}` and returns the result.
   * `{{greaterequal}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return Number(args[0]) >= Number(args[1]) ? "1" : "0";
    }
}
