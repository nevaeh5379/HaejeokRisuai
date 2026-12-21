import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{declare}}`.
 * `{{declare}}` CBS 함수입니다.
 */
export class DeclareCbsFunction extends CbsFunction {
  readonly name = "declare";
  readonly alias = [];
  readonly description = "Declares a data which can be used to change parser's behavior. Usage:: {{declare::declaration_name}}";

  /**
   * Runs `{{declare}}` and returns the result.
   * `{{declare}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      matcherArg.var ??= {};
      matcherArg.var[`__declared_${args[0]}__`] = "1";
      return "";
    }
}
