import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{settempvar}}`.
 * `{{settempvar}}` CBS 함수입니다.
 */
export class SetTempVarCbsFunction extends CbsFunction {
  readonly name = "settempvar";
  readonly alias = [];
  readonly description = "Sets a temporary variable to the specified value. Temporary variables only exist during current script execution. Always returns empty string.\n\nUsage:: {{settempvar::variableName::value}}";

  /**
   * Runs `{{settempvar}}` and returns the result.
   * `{{settempvar}}`을 실행해 결과를 반환합니다.
   *
   * @param _ctx - Shared CBS runtime context (unused). CBS 실행 컨텍스트입니다(미사용).
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param vars - Temporary variables for this parse pass, or `null`. 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    _ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    args: string[],
    vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const nextVars = vars ?? {};
      nextVars[args[0]] = args[1];
      return {
        text: "",
        var: nextVars,
      };
    }
}
