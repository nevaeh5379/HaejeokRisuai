import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{file}}`.
 * `{{file}}` CBS 함수입니다.
 */
export class FileCbsFunction extends CbsFunction {
  readonly name = "file";
  readonly alias = [];
  readonly description = "Handles file display or decoding. In display mode, shows filename in a formatted div. Otherwise, decodes base64 content to UTF-8 text.\n\nUsage:: {{file::filename::base64content}}";

  /**
   * Runs `{{file}}` and returns the result.
   * `{{file}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      if (matcherArg.displaying) {
        return `<br><div class="risu-file">${args[0]}</div><br>`;
      }

      return Buffer.from(args[1], "base64").toString("utf-8");
    }
}
