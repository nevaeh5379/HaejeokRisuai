import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{randint}}`.
 * `{{randint}}` CBS 함수입니다.
 */
export class RandIntCbsFunction extends CbsFunction {
  readonly name = "randint";
  readonly alias = [];
  readonly description = 'Generates a random integer between min and max values (inclusive). Returns "NaN" if arguments are not valid numbers.\n\nUsage:: {{randint::1::10}} → random number 1-10';

  /**
   * Runs `{{randint}}` and returns the result.
   * `{{randint}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const min = Number(args[0]);
      const max = Number(args[1]);
      if (isNaN(min) || isNaN(max)) return "NaN";

      return (Math.floor(Math.random() * (max - min + 1)) + min).toString();
    }
}
