import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{average}}`.
 * `{{average}}` CBS 함수.
 */
export class AverageCbsFunction extends CbsFunction {
  readonly name = "average";
  readonly alias = [];
  readonly description = "Returns the arithmetic mean of all numeric values provided. Can take array as first argument or multiple arguments. Non-numeric values treated as 0.\n\nUsage:: {{average::2::4::6}} → 4";

  /**
   * Runs `{{average}}` and returns the result.
   * `{{average}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const val = args.length > 1 ? args : Array.from(ctx.parseArray(args[0]));
      const sum = val
        .map((f) => {
          const num = Number(f);
          if (Number.isNaN(num)) return 0;

          return num;
        })
        .reduce((a, b) => a + b, 0);
      return (sum / val.length).toString();
    }
}
