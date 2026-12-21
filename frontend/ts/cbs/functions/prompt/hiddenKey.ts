import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{hiddenkey}}`.
 * `{{hiddenkey}}` CBS 함수입니다.
 */
export class HiddenKeyCbsFunction extends CbsFunction {
  readonly name = "hiddenkey";
  readonly alias = [];
  readonly description = "Works as a key for activation of lores, while not being included in the model request.\n\nUsage:: {{hidden_key::some_value}}";

  /**
   * Runs `{{hiddenkey}}` and returns the result.
   * `{{hiddenkey}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "";
    }
}
