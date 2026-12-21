import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{addvar}}`.
 * `{{addvar}}` CBS 함수입니다.
 */
export class AddVarCbsFunction extends CbsFunction {
  readonly name = "addvar";
  readonly alias = [];
  readonly description = "Adds a numeric value to an existing chat variable. Treats the variable as a number, adds the specified amount, and saves the result. Only executes when runVar is true.\n\nUsage:: {{addvar::counter::5}}";

  /**
   * Runs `{{addvar}}` and returns the result.
   * `{{addvar}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      if (matcherArg.rmVar) return "";

      if (matcherArg.runVar) {
        ctx.setChatVar(
          args[0],
          (
            Number(ctx.getChatVar(args[0], matcherArg.chatTarget)) + Number(args[1])
          ).toString(),
          matcherArg.chatTarget,
        );
        return "";
      }
      return null;
    }
}
