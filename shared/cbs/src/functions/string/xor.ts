import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";
import { encodeBase64 } from "../../utils";

/**
 * CBS function `{{xor}}`.
 * `{{xor}}` CBS 함수.
 */
export class XorCbsFunction extends CbsFunction {
  readonly name = "xor";
  readonly alias = ["xorencrypt", "xorencode", "xore"];
  readonly description = "Encrypts a string using XOR cipher with 0xFF key and encodes result as base64. Simple obfuscation method. Reversible with xordecrypt.\n\nUsage:: {{xor::hello}}";

  /**
   * Runs `{{xor}}` and returns the result.
   * `{{xor}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`. 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
    const buf = new TextEncoder().encode(args[0]);
    for (let i = 0; i < buf.length; i++) buf[i] ^= 0xff;

    return encodeBase64(buf);
  }
}
