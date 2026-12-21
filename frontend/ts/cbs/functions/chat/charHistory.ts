import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{charhistory}}`.
 * `{{charhistory}}` CBS 함수입니다.
 */
export class CharHistoryCbsFunction extends CbsFunction {
  readonly name = "charhistory";
  readonly alias = ["charmessages", "char_history"];
  readonly description = "Returns all character messages in the current chat as a JSON array. Each message object contains role, data, and other metadata. Data is processed through chat parser.\n\nUsage:: {{charhistory}}";

  /**
   * Runs `{{charhistory}}` and returns the result.
   * `{{charhistory}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const { chat } = ctx.getRoom(matcherArg);
      if (!chat) return ctx.makeArray([]);
      return ctx.makeArray(
        chat.message
          .filter((v) => {
            return v.role === "char";
          })
          .map((v) => {
            const cloned = ctx.safeStructuredClone(v);
            cloned.data = ctx.risuChatParser(cloned.data, matcherArg);
            return JSON.stringify(cloned);
          }),
      );
    }
}
