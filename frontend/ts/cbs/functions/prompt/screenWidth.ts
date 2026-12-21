import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{screenwidth}}`.
 * `{{screenwidth}}` CBS 함수입니다.
 */
export class ScreenWidthCbsFunction extends CbsFunction {
  readonly name = "screenwidth";
  readonly alias = ["screen_width"];
  readonly description = "Returns the current screen/viewport width in pixels as a string. Updates dynamically with window resizing. Useful for responsive layouts.\n\nUsage:: {{screenwidth}}";

  /**
   * Runs `{{screenwidth}}` and returns the result.
   * `{{screenwidth}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return window.innerWidth.toString();
    }
}
