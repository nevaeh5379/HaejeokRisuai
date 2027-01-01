import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{arrayshift}}`.
 * `{{arrayshift}}` CBS 함수.
 */
export class ArrayShiftCbsFunction extends CbsFunction {
  readonly name = "arrayshift";
  readonly alias = ["arrayshift"];
  readonly description = 'Removes and discards the first element from a JSON array. Returns the modified array without the first element.\n\nUsage:: {{arrayshift::["a","b","c"]}} → ["b","c"]';

  /**
   * Runs `{{arrayshift}}` and returns the result.
   * `{{arrayshift}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const arr = Array.from(ctx.parseArray(args[0]));
      arr.shift();
      return ctx.makeArray(arr);
    }
}
