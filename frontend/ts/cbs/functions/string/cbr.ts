import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{cbr}}`.
 * `{{cbr}}` CBS 함수입니다.
 */
export class CbrCbsFunction extends CbsFunction {
  readonly name = "cbr";
  readonly alias = ["cnl", "cnewline"];
  readonly description = "Returns an escaped newline character (\\\\n). With optional numeric argument, repeats the character that many times (minimum 1).\n\nUsage:: {{cbr}} or {{cbr::3}}";

  /**
   * Runs `{{cbr}}` and returns the result.
   * `{{cbr}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, str, , args]: CbsExecuteParams): RegisterCallbackResult {
      if (args.length > 0) {
        return str.repeat(Number(args[0]) < 1 ? 1 : Number(args[0]));
      }

      return "\\n";
    }
}
