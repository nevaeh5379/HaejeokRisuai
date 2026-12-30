import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{arraypop}}`.
 * `{{arraypop}}` CBS 함수.
 */
export class ArrayPopCbsFunction extends CbsFunction {
  readonly name = "arraypop";
  readonly alias = ["arraypop"];
  readonly description = 'Removes and discards the last element from a JSON array. Returns the modified array without the last element.\n\nUsage:: {{arraypop::["a","b","c"]}} → ["a","b"]';

  /**
   * Runs `{{arraypop}}` and returns the result.
   * `{{arraypop}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const arr = Array.from(ctx.parseArray(args[0]));
      arr.pop();
      return ctx.makeArray(arr);
    }
}
