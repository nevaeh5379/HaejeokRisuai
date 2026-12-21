import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{previouscharchat}}`.
 * `{{previouscharchat}}` CBS 함수입니다.
 */
export class PreviousCharChatCbsFunction extends CbsFunction {
  readonly name = "previouscharchat";
  readonly alias = ["previouscharchat", "lastcharmessage"];
  readonly description = "Returns the last message sent by the character in the current chat. Searches backwards from the current message position to find the most recent character message. If no character messages exist, returns the first message or selected alternate greeting.\n\nUsage:: {{previouscharchat}}";

  /**
   * Runs `{{previouscharchat}}` and returns the result.
   * `{{previouscharchat}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const { room: selchar, chat } = ctx.getRoom(matcherArg);
      if (!selchar || !chat) return "";
      let pointer =
        matcherArg.chatID !== -1
          ? matcherArg.chatID - 1
          : chat.message.length - 1;
      while (pointer >= 0) {
        if (chat.message[pointer].role === "char") {
          return chat.message[pointer].data;
        }

        pointer--;
      }
      const fmIndex = chat.fmIndex ?? -1;
      return fmIndex === -1
        ? selchar.firstMessage
        : (selchar.alternateGreetings[fmIndex] ?? selchar.firstMessage);
    }
}
