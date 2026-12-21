import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{notequal}}`.
 * `{{notequal}}` CBS 함수입니다.
 */
export class NotEqualCbsFunction extends CbsFunction {
  readonly name = "notequal";
  readonly alias = ["not_equal"];
  readonly description = 'Compares two values for inequality. Returns "1" if values are different (string comparison), "0" if identical. Case-sensitive.\n\nUsage:: {{notequal::value1::value2}}';

  /**
   * Runs `{{notequal}}` and returns the result.
   * `{{notequal}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return args[0] !== args[1] ? "1" : "0";
    }
}
