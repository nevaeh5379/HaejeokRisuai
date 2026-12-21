import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{hash}}`.
 * `{{hash}}` CBS 함수입니다.
 */
export class HashCbsFunction extends CbsFunction {
  readonly name = "hash";
  readonly alias = [];
  readonly description = "Generates a deterministic 7-digit number based on the input string hash. Same input always produces the same output. Useful for consistent randomization.\n\nUsage:: {{hash::hello}} → 1234567";

  /**
   * Runs `{{hash}}` and returns the result.
   * `{{hash}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return (ctx.pickHashRand(0, args[0]) * 10000000 + 1)
        .toFixed(0)
        .padStart(7, "0");
    }
}
