import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{crypt}}`.
 * `{{crypt}}` CBS 함수입니다.
 */
export class CryptCbsFunction extends CbsFunction {
  readonly name = "crypt";
  readonly alias = ["crypto", "caesar", "encrypt", "decrypt"];
  readonly description = "Applies Caesar cipher encryption/decryption with custom shift value (default 32768). Shifts Unicode character codes within 16-bit range. By using default shift, it can be used for both encryption and decryption.\n\nUsage:: {{crypt::hello}} or {{crypt::hello::1000}}";

  /**
   * Runs `{{crypt}}` and returns the result.
   * `{{crypt}}`을 실행해 결과를 반환합니다.
   *
   * @param _ctx - Shared CBS runtime context (unused). CBS 실행 컨텍스트입니다(미사용).
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    _ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      let shift = args[1] ? Number(args[1]) : 32768;
      if (isNaN(shift)) shift = 32768;

      let result = "";
      for (let i = 0; i < args[0].length; i++) {
        const charCode = args[0].charCodeAt(i);
        if (charCode > 65535) {
          result += args[0][i];
          continue;
        }
        let shiftedCode = charCode + shift;
        if (shiftedCode > 65535) shiftedCode -= 65536;

        result += String.fromCharCode(shiftedCode);
      }
      return result;
    }
}
