import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{any}}`.
 * `{{any}}` CBS 함수.
 */
export class AnyCbsFunction extends CbsFunction {
  readonly name = "any";
  readonly alias = [];
  readonly description = 'Returns "1" if any provided value is "1", otherwise returns "0". Can take array as first argument or multiple arguments. Logical OR of all values.\n\nUsage:: {{any::0::1::0}} → 1';

  /**
   * Runs `{{any}}` and returns the result.
   * `{{any}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const array = args.length > 1 ? args : Array.from(ctx.parseArray(args[0]));
      const any = array.some((f) => {
        return f === "1";
      });
      return any ? "1" : "0";
    }
}
