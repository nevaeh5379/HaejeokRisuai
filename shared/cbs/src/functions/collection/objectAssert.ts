import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{objectassert}}`.
 * `{{objectassert}}` CBS 함수.
 */
export class ObjectAssertCbsFunction extends CbsFunction {
  readonly name = "objectassert";
  readonly alias = ["dictassert", "object_assert"];
  readonly description = 'Sets a property in a JSON object only if the property doesn\'t already exist. Returns the modified object as JSON. Used for default values.\n\nUsage:: {{objectassert::{"a":1}::b::2}} → {"a":1,"b":2}';

  /**
   * Runs `{{objectassert}}` and returns the result.
   * `{{objectassert}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
    const dict = ctx.parseDict(args[0]);
    const entries = Object.entries(dict);
    const existing = entries.find(([key]) => key === args[1]);
    if (existing && existing[1]) return JSON.stringify(dict);
    return JSON.stringify(Object.fromEntries([...entries, [args[1], args[2]]]));
  }
}
