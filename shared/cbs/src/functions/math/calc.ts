import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";
import { substituteCalcVarsWithReader } from "../../calcVars";

/**
 * CBS function `{{calc}}`.
 * `{{calc}}` CBS 함수.
 */
export class CalcCbsFunction extends CbsFunction {
  readonly name = "calc";
  readonly alias = [];
  readonly description = "Evaluates a mathematical expression and returns the result as a string. Supports basic arithmetic operations (+, -, *, /, parentheses).\n\nUsage:: {{calc::2+2*3}}";

  /**
   * Runs `{{calc}}` and returns the result.
   * `{{calc}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
    return ctx
      .calcString(
        substituteCalcVarsWithReader(args[0], {
          getChatVar: (name) => ctx.getChatVar(name, matcherArg.chatTarget),
          getGlobalChatVar: (name) =>
            ctx.getGlobalChatVar(name, matcherArg.chatTarget),
        }),
      )
      .toString();
  }
}
