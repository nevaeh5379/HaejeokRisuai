import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{displayescapedsemicolon}}`.
 * `{{displayescapedsemicolon}}` CBS 함수입니다.
 */
export class DisplayEscapedSemicolonCbsFunction extends CbsFunction {
  readonly name = "displayescapedsemicolon";
  readonly alias = [";"];
  readonly description = "Returns a special Unicode character that displays as a semicolon ; but won't interfere with parsing. Used for literal semicolons in output.\n\nUsage:: {{displayescapedsemicolon}}";

  /**
   * Runs `{{displayescapedsemicolon}}` and returns the result.
   * `{{displayescapedsemicolon}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\uE9BF";
    }
}
