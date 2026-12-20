import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{tempvar}}`.
 * `{{tempvar}}` CBS 함수입니다.
 */
export class TempVarCbsFunction extends CbsFunction {
  readonly name = "tempvar";
  readonly alias = ["gettempvar"];
  readonly description = "Gets the value of a temporary variable by name. Temporary variables only exist during the current script execution. Returns empty string if variable doesn't exist.\n\nUsage:: {{tempvar::variableName}}";

  /**
   * Runs `{{tempvar}}` and returns the result.
   * `{{tempvar}}`을 실행해 결과를 반환합니다.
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
      return {
        text: nextVars[args[0]] ?? "",
        var: nextVars,
      };
    }
}
