import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{sum}}`.
 * `{{sum}}` CBS 함수.
 */
export class SumCbsFunction extends CbsFunction {
  readonly name = "sum";
  readonly alias = [];
  readonly description = "Returns the sum of all numeric values provided. Can take array as first argument or multiple arguments. Non-numeric values treated as 0.\n\nUsage:: {{sum::1::2::3}} → 6";

  /**
   * Runs `{{sum}}` and returns the result.
   * `{{sum}}` 실행 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const val = args.length > 1 ? args : Array.from(ctx.parseArray(args[0]));
      return val
        .map((f) => {
          const num = Number(f);
          if (Number.isNaN(num)) return 0;

          return num;
        })
        .reduce((a, b) => a + b, 0)
        .toString();
    }
}
