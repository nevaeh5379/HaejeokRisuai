import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{isotime}}`.
 * `{{isotime}}` CBS 함수입니다.
 */
export class IsoTimeCbsFunction extends CbsFunction {
  readonly name = "isotime";
  readonly alias = [];
  readonly description = "Returns the current UTC time in HH:MM:SS format. Useful for timezone-independent time references.\n\nUsage:: {{isotime}}";

  /**
   * Runs `{{isotime}}` and returns the result.
   * `{{isotime}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      const now = new Date();
      return `${now.getUTCHours()}:${now.getUTCMinutes()}:${now.getUTCSeconds()}`;
    }
}
