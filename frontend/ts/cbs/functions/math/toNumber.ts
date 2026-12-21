import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{tonumber}}`.
 * `{{tonumber}}` CBS 함수입니다.
 */
export class ToNumberCbsFunction extends CbsFunction {
  readonly name = "tonumber";
  readonly alias = [];
  readonly description = "Extracts only numeric characters (0-9) and decimal points from a string, removing all other characters.\n\nUsage:: {{tonumber::abc123.45def}} → 123.45";

  /**
   * Runs `{{tonumber}}` and returns the result.
   * `{{tonumber}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return [...args[0]]
        .filter((v) => {
          return !isNaN(Number(v)) || v === ".";
        })
        .join("");
    }
}
