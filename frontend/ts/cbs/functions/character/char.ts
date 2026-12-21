import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{char}}`.
 * `{{char}}` CBS 함수입니다.
 */
export class CharCbsFunction extends CbsFunction {
  readonly name = "char";
  readonly alias = ["bot"];
  readonly description = 'Returns the name or nickname of the current character/bot. In consistent character mode, returns "botname". For group chats, returns the group name.\n\nUsage:: {{char}}';

  /**
   * Runs `{{char}}` and returns the result.
   * `{{char}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      if (matcherArg.consistantChar) return "botname";

      if (matcherArg.chara) {
        if (typeof matcherArg.chara === "string") return matcherArg.chara;
        return matcherArg.chara.nickname || matcherArg.chara.name;
      }
      const currentChar = ctx.getRoom(matcherArg).room;
      return currentChar?.nickname || currentChar?.name || "botname";
    }
}
