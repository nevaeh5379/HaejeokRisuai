import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{cbr}}`.
 * `{{cbr}}` CBS 함수입니다.
 */
export class CbrCbsFunction extends CbsFunction {
  readonly name = "cbr";
  readonly alias = ["cnl", "cnewline"];
  readonly description = "Returns an escaped newline character (\\\\n). With optional numeric argument, repeats the character that many times (minimum 1).\n\nUsage:: {{cbr}} or {{cbr::3}}";

  /**
   * Runs `{{cbr}}` and returns the result.
   * `{{cbr}}`을 실행해 결과를 반환합니다.
   *
   * @param _ctx - Shared CBS runtime context (unused). CBS 실행 컨텍스트입니다(미사용).
   * @param str - Raw matched CBS text. 매칭된 원본 CBS 문자열입니다.
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    _ctx: CbsContext,
    str: string,
    _matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      if (args.length > 0) {
        return str.repeat(Number(args[0]) < 1 ? 1 : Number(args[0]));
      }

      return "\\n";
    }
}
