import { CbsFunction } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{br}}`.
 * `{{br}}` CBS 함수입니다.
 */
export class BrCbsFunction extends CbsFunction {
  readonly name = "br";
  readonly alias = ["newline"];
  readonly description = "Returns a literal newline character (\\n). Useful for formatting text with line breaks in templates.\n\nUsage:: {{br}}";

  /**
   * Runs `{{br}}` and returns the result.
   * `{{br}}`을 실행해 결과를 반환합니다.
   *
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(): RegisterCallbackResult {
      return "\n";
    }
}
