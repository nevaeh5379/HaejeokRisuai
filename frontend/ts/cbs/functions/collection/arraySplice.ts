import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{arraysplice}}`.
 * `{{arraysplice}}` CBS 함수입니다.
 */
export class ArraySpliceCbsFunction extends CbsFunction {
  readonly name = "arraysplice";
  readonly alias = ["arraysplice"];
  readonly description = 'Modifies an array by removing elements and optionally inserting new ones at a specific index. Parameters: array, startIndex, deleteCount, newElement.\n\nUsage:: {{arraysplice::["a","b","c"]::1::1::x}} → ["a","x","c"]';

  /**
   * Runs `{{arraysplice}}` and returns the result.
   * `{{arraysplice}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const arr = ctx.parseArray(args[0]);
      arr.splice(Number(args[1]), Number(args[2]), args[3]);
      return ctx.makeArray(arr);
    }
}
