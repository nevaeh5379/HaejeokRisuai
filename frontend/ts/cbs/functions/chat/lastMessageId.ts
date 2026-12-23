import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{lastmessageid}}`.
 * `{{lastmessageid}}` CBS 함수.
 */
export class LastMessageIdCbsFunction extends CbsFunction {
  readonly name = "lastmessageid";
  readonly alias = ["lastmessageindex"];
  readonly description = "Returns the index of the last message in the chat as a string (0-based indexing). Returns empty string if no character selected.\n\nUsage:: {{lastmessageid}}";

  /**
   * Runs `{{lastmessageid}}` and returns the result.
   * `{{lastmessageid}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const { chat } = ctx.getRoom(matcherArg);
      if (!chat) return "";
      const offset = chat.messageOffset ?? 0;
      return (offset + chat.message.length - 1).toString();
    }
}
