import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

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
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param matcherArg - Current parser state and chat info. 현재 파서 상태와 채팅 정보입니다.
   * @param _args - Arguments passed after `::` (unused). `::` 뒤에 전달된 인자 목록입니다(미사용).
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    matcherArg: matcherArg,
    _args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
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
