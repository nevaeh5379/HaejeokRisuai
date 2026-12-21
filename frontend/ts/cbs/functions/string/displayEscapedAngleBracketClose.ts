import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{displayescapedanglebracketclose}}`.
 * `{{displayescapedanglebracketclose}}` CBS 함수입니다.
 */
export class DisplayEscapedAngleBracketCloseCbsFunction extends CbsFunction {
  readonly name = "displayescapedanglebracketclose";
  readonly alias = ["deabc", ">"];
  readonly description = "Returns a special Unicode character that displays as a closing angle bracket > but won't interfere with HTML parsing. Used for literal angle brackets.\n\nUsage:: {{displayescapedanglebracketclose}}";

  /**
   * Runs `{{displayescapedanglebracketclose}}` and returns the result.
   * `{{displayescapedanglebracketclose}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\uE9BD";
    }
}
