import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{lastmessage}}`.
 * `{{lastmessage}}` CBS 함수입니다.
 */
export class LastMessageCbsFunction extends CbsFunction {
  readonly name = "lastmessage";
  readonly alias = [];
  readonly description = "Returns the content/data of the last message in the current chat, regardless of role (user/char). Returns empty string if no character selected.\n\nUsage:: {{lastmessage}}";

  /**
   * Runs `{{lastmessage}}` and returns the result.
   * `{{lastmessage}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const { chat } = ctx.getRoom(matcherArg);
      if (!chat?.message.length) return "";
      return chat.message[chat.message.length - 1].data;
    }
}
