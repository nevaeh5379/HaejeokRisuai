import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{displayescapedbracketclose}}`.
 * `{{displayescapedbracketclose}}` CBS 함수입니다.
 */
export class DisplayEscapedBracketCloseCbsFunction extends CbsFunction {
  readonly name = "displayescapedbracketclose";
  readonly alias = ["debc", ")"];
  readonly description = "Returns a special Unicode character that displays as a closing parenthesis ) but won't interfere with parsing. Used for literal parentheses in output.\n\nUsage:: {{displayescapedbracketclose}}";

  /**
   * Runs `{{displayescapedbracketclose}}` and returns the result.
   * `{{displayescapedbracketclose}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\uE9BB";
    }
}
