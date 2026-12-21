import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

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
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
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
