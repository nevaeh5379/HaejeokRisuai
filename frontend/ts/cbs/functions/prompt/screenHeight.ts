import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{screenheight}}`.
 * `{{screenheight}}` CBS 함수입니다.
 */
export class ScreenHeightCbsFunction extends CbsFunction {
  readonly name = "screenheight";
  readonly alias = ["screen_height"];
  readonly description = "Returns the current screen/viewport height in pixels as a string. Updates dynamically with window resizing. Useful for responsive layouts.\n\nUsage:: {{screenheight}}";

  /**
   * Runs `{{screenheight}}` and returns the result.
   * `{{screenheight}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return window.innerHeight.toString();
    }
}
