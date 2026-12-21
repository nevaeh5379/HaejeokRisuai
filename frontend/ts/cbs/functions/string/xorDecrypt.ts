import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{xordecrypt}}`.
 * `{{xordecrypt}}` CBS 함수입니다.
 */
export class XorDecryptCbsFunction extends CbsFunction {
  readonly name = "xordecrypt";
  readonly alias = ["xordecode", "xord"];
  readonly description = "Decrypts a base64-encoded XOR-encrypted string back to original text. Reverses the xor function using same 0xFF key.\n\nUsage:: {{xordecrypt::base64string}}";

  /**
   * Runs `{{xordecrypt}}` and returns the result.
   * `{{xordecrypt}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const buf = Buffer.from(args[0], "base64");
      for (let i = 0; i < buf.length; i++) buf[i] ^= 0xff;

      return new TextDecoder().decode(buf);
    }
}
