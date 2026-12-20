import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{history}}`.
 * `{{history}}` CBS 함수입니다.
 */
export class HistoryCbsFunction extends CbsFunction {
  readonly name = "history";
  readonly alias = ["messages"];
  readonly description = 'Returns chat history as a JSON array. With no arguments, returns full message objects. With "role" argument, prefixes each message with "role: ". Includes first message/greeting.\n\nUsage:: {{history}} or {{history::role}}';

  /**
   * Runs `{{history}}` and returns the result.
   * `{{history}}`을 실행해 결과를 반환합니다.
   *
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param matcherArg - Current parser state and chat info. 현재 파서 상태와 채팅 정보입니다.
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      if (args.length === 0) {
        const { room: selchar, chat } = ctx.getRoom(matcherArg);
        if (!selchar || !chat) return ctx.makeArray([]);
        const fmIndex = chat.fmIndex ?? -1;
        return ctx.makeArray(
          [
            {
              role: "char",
              data:
                fmIndex === -1
                  ? selchar.firstMessage
                  : (selchar.alternateGreetings[fmIndex] ??
                    selchar.firstMessage),
            },
          ]
            .concat(chat.message)
            .map((v) => {
              v = ctx.safeStructuredClone(v);
              v.data = ctx.risuChatParser(v.data, matcherArg);
              return JSON.stringify(v);
            }),
        );
      }
      const { chat } = ctx.getRoom(matcherArg);
      if (!chat) return ctx.makeArray([]);
      return ctx.makeArray(
        chat.message.map((f) => {
          let data = "";
          if (args.includes("role")) data += f.role + ": ";

          data += f.data;
          return data;
        }),
      );
    }
}
