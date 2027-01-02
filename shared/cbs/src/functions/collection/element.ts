import { CbsFunction, type CbsExecuteParams } from "../../base";
import { readCbsElementPathText } from "../../boundaries/cbsJson";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{element}}`.
 * `{{element}}` CBS 함수.
 */
export class ElementCbsFunction extends CbsFunction {
  readonly name = "element";
  readonly alias = ["ele"];
  readonly description =
    'Retrieves a deeply nested element from a JSON structure using multiple keys/indices. Traverses the object path step by step. Returns "null" if any step fails.\n\nUsage:: {{element::{"user":{"name":"John"}}::user::name}} → John';

  /**
   * Runs `{{element}}` and returns the result.
   * `{{element}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
    return readCbsElementPathText(args[0], args.slice(1));
  }
}
