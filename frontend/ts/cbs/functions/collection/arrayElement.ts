import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{arrayelement}}`.
 * `{{arrayelement}}` CBS 함수입니다.
 */
export class ArrayElementCbsFunction extends CbsFunction {
  readonly name = "arrayelement";
  readonly alias = ["arrayelement"];
  readonly description = 'Retrieves the element at the specified index from a JSON array. Uses 0-based indexing. Returns "null" if index is out of bounds.\n\nUsage:: {{arrayelement::["a","b","c"]::1}} → b';

  /**
   * Runs `{{arrayelement}}` and returns the result.
   * `{{arrayelement}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const element = ctx.parseArray(args[0]).at(Number(args[1])) ?? "null";
      return typeof element === "object"
        ? JSON.stringify(element)
        : String(element);
    }
}
