import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{dictelement}}`.
 * `{{dictelement}}` CBS 함수.
 */
export class DictElementCbsFunction extends CbsFunction {
  readonly name = "dictelement";
  readonly alias = ["dictelement", "objectelement"];
  readonly description = 'Retrieves the value associated with a key from a JSON object/dictionary. Returns "null" if key doesn\'t exist.\n\nUsage:: {{dictelement::{"name":"John"}::name}} → John';

  /**
   * Runs `{{dictelement}}` and returns the result.
   * `{{dictelement}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
    const dict = ctx.parseDict(args[0]);
    const raw: unknown = Object.hasOwn(dict, args[1])
      ? Object.getOwnPropertyDescriptor(dict, args[1])?.value
      : undefined;
    const element = raw ?? "null";
    return typeof element === "object"
      ? JSON.stringify(element)
      : String(element);
  }
}
