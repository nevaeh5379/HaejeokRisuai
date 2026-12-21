import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{fromhex}}`.
 * `{{fromhex}}` CBS 함수입니다.
 */
export class FromHexCbsFunction extends CbsFunction {
  readonly name = "fromhex";
  readonly alias = [];
  readonly description = "Converts a hexadecimal string to its decimal number equivalent. Parses base-16 input to base-10 output.\n\nUsage:: {{fromhex::FF}} → 255";

  /**
   * Runs `{{fromhex}}` and returns the result.
   * `{{fromhex}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return Number.parseInt(args[0], 16).toString();
    }
}
