import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{displayescapedcolon}}`.
 * `{{displayescapedcolon}}` CBS 함수입니다.
 */
export class DisplayEscapedColonCbsFunction extends CbsFunction {
  readonly name = "displayescapedcolon";
  readonly alias = ["dec", ":"];
  readonly description = "Returns a special Unicode character that displays as a colon : but won't be parsed as CBS argument separator. Used for literal colons in output.\n\nUsage:: {{displayescapedcolon}}";

  /**
   * Runs `{{displayescapedcolon}}` and returns the result.
   * `{{displayescapedcolon}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\uE9BE";
    }
}
