import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{arrayassert}}`.
 * `{{arrayassert}}` CBS 함수.
 */
export class ArrayAssertCbsFunction extends CbsFunction {
  readonly name = "arrayassert";
  readonly alias = ["arrayassert"];
  readonly description = 'Sets an array element at the specified index only if the index is currently out of bounds (extends array). Fills gaps with undefined.\n\nUsage:: {{arrayassert::["a"]::5::b}} → array with element "b" at index 5';

  /**
   * Runs `{{arrayassert}}` and returns the result.
   * `{{arrayassert}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const arr = Array.from(ctx.parseArray(args[0]));
      const index = Number(args[1]);
      if (index >= arr.length) arr[index] = args[2];

      return ctx.makeArray(arr);
    }
}
