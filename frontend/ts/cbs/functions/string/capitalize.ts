import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{capitalize}}`.
 * `{{capitalize}}` CBS 함수입니다.
 */
export class CapitalizeCbsFunction extends CbsFunction {
  readonly name = "capitalize";
  readonly alias = [];
  readonly description = "Capitalizes only the first character of a string, leaving the rest unchanged. Useful for sentence-case formatting.\n\nUsage:: {{capitalize::hello world}} → Hello world";

  /**
   * Runs `{{capitalize}}` and returns the result.
   * `{{capitalize}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return args[0].charAt(0).toUpperCase() + args[0].slice(1);
    }
}
