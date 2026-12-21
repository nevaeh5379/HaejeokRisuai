import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{displayescapedanglebracketopen}}`.
 * `{{displayescapedanglebracketopen}}` CBS 함수입니다.
 */
export class DisplayEscapedAngleBracketOpenCbsFunction extends CbsFunction {
  readonly name = "displayescapedanglebracketopen";
  readonly alias = ["deabo", "<"];
  readonly description = "Returns a special Unicode character that displays as an opening angle bracket < but won't interfere with HTML parsing. Used for literal angle brackets.\n\nUsage:: {{displayescapedanglebracketopen}}";

  /**
   * Runs `{{displayescapedanglebracketopen}}` and returns the result.
   * `{{displayescapedanglebracketopen}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\uE9BC";
    }
}
