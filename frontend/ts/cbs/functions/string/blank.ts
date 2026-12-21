import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{blank}}`.
 * `{{blank}}` CBS 함수입니다.
 */
export class BlankCbsFunction extends CbsFunction {
  readonly name = "blank";
  readonly alias = ["none"];
  readonly description = "Returns an empty string. Useful for clearing variables or creating conditional empty outputs.\n\nUsage:: {{blank}}";

  /**
   * Runs `{{blank}}` and returns the result.
   * `{{blank}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "";
    }
}
