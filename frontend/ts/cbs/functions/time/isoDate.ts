import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{isodate}}`.
 * `{{isodate}}` CBS 함수입니다.
 */
export class IsoDateCbsFunction extends CbsFunction {
  readonly name = "isodate";
  readonly alias = [];
  readonly description = "Returns the current UTC date in YYYY-MM-DD format (month not zero-padded). Useful for timezone-independent date references.\n\nUsage:: {{isodate}}";

  /**
   * Runs `{{isodate}}` and returns the result.
   * `{{isodate}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      const now = new Date();
      return `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`;
    }
}
