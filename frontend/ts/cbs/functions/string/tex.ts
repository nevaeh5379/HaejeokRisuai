import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{tex}}`.
 * `{{tex}}` CBS 함수입니다.
 */
export class TexCbsFunction extends CbsFunction {
  readonly name = "tex";
  readonly alias = ["latex", "katex"];
  readonly description = "Renders LaTeX math expressions. Wraps the input in double dollar signs for display.\n\nUsage:: {{tex::E=mc^2}}";

  /**
   * Runs `{{tex}}` and returns the result.
   * `{{tex}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      return `$$${args[0]}$$`;
    }
}
