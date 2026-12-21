import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{role}}`.
 * `{{role}}` CBS 함수입니다.
 */
export class RoleCbsFunction extends CbsFunction {
  readonly name = "role";
  readonly alias = [];
  readonly description = 'Returns the role of the current message ("user", "char", "system"). Uses chatRole from conditions if available, "char" for first messages, or actual message role.\n\nUsage:: {{role}}';

  /**
   * Runs `{{role}}` and returns the result.
   * `{{role}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      if (matcherArg.cbsConditions.chatRole) {
        return matcherArg.cbsConditions.chatRole;
      }

      if (matcherArg.cbsConditions.firstmsg) return "char";

      if (matcherArg.chatID !== -1) {
        const { chat } = ctx.getRoom(matcherArg);
        return (
          chat?.message[matcherArg.chatID]?.role ?? matcherArg.role ?? "null"
        );
      }
      return matcherArg.role ?? "null";
    }
}
