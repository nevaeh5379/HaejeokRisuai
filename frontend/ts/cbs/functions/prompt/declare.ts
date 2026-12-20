import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{declare}}`.
 * `{{declare}}` CBS 함수입니다.
 */
export class DeclareCbsFunction extends CbsFunction {
  readonly name = "declare";
  readonly alias = [];
  readonly description = "Declares a data which can be used to change parser's behavior. Usage:: {{declare::declaration_name}}";

  /**
   * Runs `{{declare}}` and returns the result.
   * `{{declare}}`을 실행해 결과를 반환합니다.
   *
   * @param _ctx - Shared CBS runtime context (unused). CBS 실행 컨텍스트입니다(미사용).
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param matcherArg - Current parser state and chat info. 현재 파서 상태와 채팅 정보입니다.
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    _ctx: CbsContext,
    _str: string,
    matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      matcherArg.var ??= {};
      matcherArg.var[`__declared_${args[0]}__`] = "1";
      return "";
    }
}
