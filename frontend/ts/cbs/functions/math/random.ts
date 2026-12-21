import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{random}}`.
 * `{{random}}` CBS 함수입니다.
 */
export class RandomCbsFunction extends CbsFunction {
  readonly name = "random";
  readonly alias = [];
  readonly description = 'Returns a random number between 0 and 1 if no arguments. With one argument, returns a random element from the provided array or string split by commas/colons. With multiple arguments, returns a random argument.\n\nUsage:: {{random}} or {{random::a,b,c}} → "b"';

  /**
   * Runs `{{random}}` and returns the result.
   * `{{random}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      return ctx.pickRandomItem(matcherArg, args, Math.random());
    }
}
