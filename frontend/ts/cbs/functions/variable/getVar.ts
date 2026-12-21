import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{getvar}}`.
 * `{{getvar}}` CBS 함수입니다.
 */
export class GetVarCbsFunction extends CbsFunction {
  readonly name = "getvar";
  readonly alias = [];
  readonly description = "Gets the value of a persistent chat variable by name. Chat variables are saved with the chat and persist between sessions. Returns empty string if variable doesn't exist.\n\nUsage:: {{getvar::variableName}}";

  /**
   * Runs `{{getvar}}` and returns the result.
   * `{{getvar}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      return ctx.getChatVar(args[0], matcherArg.chatTarget);
    }
}
