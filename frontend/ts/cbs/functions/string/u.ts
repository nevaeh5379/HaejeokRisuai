import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{u}}`.
 * `{{u}}` CBS 함수입니다.
 */
export class UCbsFunction extends CbsFunction {
  readonly name = "u";
  readonly alias = ["unicodedecodefromhex"];
  readonly description = "Converts a hexadecimal Unicode code to its corresponding character. Useful for special characters and symbols.\n\nUsage:: {{u::41}} → A";

  /**
   * Runs `{{u}}` and returns the result.
   * `{{u}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return String.fromCharCode(parseInt(args[0], 16));
    }
}
