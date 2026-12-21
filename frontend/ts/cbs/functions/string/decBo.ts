import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{decbo}}`.
 * `{{decbo}}` CBS 함수입니다.
 */
export class DecBoCbsFunction extends CbsFunction {
  readonly name = "decbo";
  readonly alias = ["displayescapedcurlybracketopen"];
  readonly description = "Returns a special Unicode character that displays as an opening curly bracket { but won't be parsed as CBS syntax. Used to display literal braces in output.\n\nUsage:: {{decbo}}";

  /**
   * Runs `{{decbo}}` and returns the result.
   * `{{decbo}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\uE9b8";
    }
}
