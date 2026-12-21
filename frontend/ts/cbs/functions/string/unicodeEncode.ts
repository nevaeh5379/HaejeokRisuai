import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{unicodeencode}}`.
 * `{{unicodeencode}}` CBS 함수입니다.
 */
export class UnicodeEncodeCbsFunction extends CbsFunction {
  readonly name = "unicodeencode";
  readonly alias = ["unicode_encode"];
  readonly description = "Returns the Unicode code point of a character at the specified index (default 0) in the string. Returns numeric code as string.\n\nUsage:: {{unicodeencode::A}} → 65";

  /**
   * Runs `{{unicodeencode}}` and returns the result.
   * `{{unicodeencode}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return args[0].charCodeAt(args[1] ? Number(args[1]) : 0).toString();
    }
}
