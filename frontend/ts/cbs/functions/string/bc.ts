import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{bc}}`.
 * `{{bc}}` CBS 함수입니다.
 */
export class BcCbsFunction extends CbsFunction {
  readonly name = "bc";
  readonly alias = ["ddecbc", "doubledisplayescapedcurlybracketclose"];
  readonly description = "Returns two special Unicode characters that display as closing double curly brackets }} but won't be parsed as CBS syntax. Used to display literal CBS syntax.\n\nUsage:: {{bc}}";

  /**
   * Runs `{{bc}}` and returns the result.
   * `{{bc}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\uE9b9\uE9b9";
    }
}
