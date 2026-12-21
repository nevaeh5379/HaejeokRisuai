import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{risu}}`.
 * `{{risu}}` CBS 함수입니다.
 */
export class RisuCbsFunction extends CbsFunction {
  readonly name = "risu";
  readonly alias = [];
  readonly description = "Displays the Risuai logo image with specified size in pixels. Default size is 45px if no argument provided. Returns HTML img element.\n\nUsage:: {{risu}} or {{risu::60}}";

  /**
   * Runs `{{risu}}` and returns the result.
   * `{{risu}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const size = args[0] || "45";
      return `<img src="/logo2.png" style="height:${size}px;width:${size}px" />`;
    }
}
