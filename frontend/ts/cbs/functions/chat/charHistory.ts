import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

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
      const { chat } = ctx.getRoom(matcherArg);
      if (!chat) return ctx.makeArray([]);
      return ctx.makeArray(
        chat.message
          .filter((v) => {
            return v.role === "char";
          })
          .map((v) => {
            v = ctx.safeStructuredClone(v);
            v.data = ctx.risuChatParser(v.data, matcherArg);
            return JSON.stringify(v);
          }),
      );
    }
}
