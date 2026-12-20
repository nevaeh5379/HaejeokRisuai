import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{setdefaultvar}}`.
 * `{{setdefaultvar}}` CBS 함수입니다.
 */
export class SetDefaultVarCbsFunction extends CbsFunction {
  readonly name = "setdefaultvar";
  readonly alias = [];
  readonly description = "Sets a chat variable to the specified value only if the variable doesn't already exist or is empty. Used for setting default values. Only executes when runVar is true.\n\nUsage:: {{setdefaultvar::variableName::defaultValue}}";

  /**
   * Runs `{{setdefaultvar}}` and returns the result.
   * `{{setdefaultvar}}`을 실행해 결과를 반환합니다.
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
      if (matcherArg.rmVar) return "";

      if (matcherArg.runVar) {
        const currentValue = ctx.getChatVar(args[0], matcherArg.chatTarget);
        if (!currentValue || currentValue === "null") {
          ctx.setChatVar(args[0], args[1], matcherArg.chatTarget);
        }

        return "";
      }
      return null;
    }
}
