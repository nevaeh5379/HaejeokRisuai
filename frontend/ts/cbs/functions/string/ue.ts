import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{ue}}`.
 * `{{ue}}` CBS 함수입니다.
 */
export class UeCbsFunction extends CbsFunction {
  readonly name = "ue";
  readonly alias = ["unicodeencodefromhex"];
  readonly description = "Converts a hexadecimal Unicode code to its corresponding character. Alias for {{u}}.\n\nUsage:: {{ue::41}} → A";

  /**
   * Runs `{{ue}}` and returns the result.
   * `{{ue}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return String.fromCharCode(parseInt(args[0], 16));
    }
}
