import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{unixtime}}`.
 * `{{unixtime}}` CBS 함수입니다.
 */
export class UnixTimeCbsFunction extends CbsFunction {
  readonly name = "unixtime";
  readonly alias = [];
  readonly description = "Returns the current unix timestamp in seconds as a string. Useful for time-based calculations and logging.\n\nUsage:: {{unixtime}}";

  /**
   * Runs `{{unixtime}}` and returns the result.
   * `{{unixtime}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      const now = new Date();
      return (now.getTime() / 1000).toFixed(0);
    }
}
