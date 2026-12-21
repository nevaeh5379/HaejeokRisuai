import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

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
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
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
              const cloned = ctx.safeStructuredClone(v);
              cloned.data = ctx.risuChatParser(cloned.data, matcherArg);
              return JSON.stringify(cloned);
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
