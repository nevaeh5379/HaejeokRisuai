import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{range}}`.
 * `{{range}}` CBS 함수입니다.
 */
export class RangeCbsFunction extends CbsFunction {
  readonly name = "range";
  readonly alias = [];
  readonly description = "Creates a JSON array of sequential numbers. Single argument: 0 to N-1. Two arguments: start to end-1. Three arguments: start to end-1 with step.\n\nUsage:: {{range::[5]}} → [0,1,2,3,4] or {{range::[2,8,2]}} → [2,4,6]";

  /**
   * Runs `{{range}}` and returns the result.
   * `{{range}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const arr = ctx.parseArray(args[0]);
      const start = arr.length > 1 ? Number(arr[0]) : 0;
      const end = arr.length > 1 ? Number(arr[1]) : Number(arr[0]);
      const step = arr.length > 2 ? Number(arr[2]) : 1;
      const out: string[] = [];

      for (let i = start; i < end; i += step) out.push(i.toString());

      return ctx.makeArray(out);
    }
}
