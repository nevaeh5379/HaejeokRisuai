import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{displayescapedbracketopen}}`.
 * `{{displayescapedbracketopen}}` CBS 함수입니다.
 */
export class DisplayEscapedBracketOpenCbsFunction extends CbsFunction {
  readonly name = "displayescapedbracketopen";
  readonly alias = ["debo", "("];
  readonly description = "Returns a special Unicode character that displays as an opening parenthesis ( but won't interfere with parsing. Used for literal parentheses in output.\n\nUsage:: {{displayescapedbracketopen}}";

  /**
   * Runs `{{displayescapedbracketopen}}` and returns the result.
   * `{{displayescapedbracketopen}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\uE9BA";
    }
}
