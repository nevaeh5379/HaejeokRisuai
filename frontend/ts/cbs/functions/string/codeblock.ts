import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{codeblock}}`.
 * `{{codeblock}}` CBS 함수입니다.
 */
export class CodeblockCbsFunction extends CbsFunction {
  readonly name = "codeblock";
  readonly alias = [];
  readonly description = "Formats text as a code block using HTML pre and code tags.\n\nUsage:: {{codeblock::some code here}}, or {{codeblock::language::some code here}} for syntax highlighting.";

  /**
   * Runs `{{codeblock}}` and returns the result.
   * `{{codeblock}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const code = args[args.length - 1]
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");

      if (args.length > 1) {
        return (
          `<pre-hljs-placeholder lang="${args[0]}">` +
          code +
          "</pre-hljs-placeholder>"
        );
      }

      return `<pre><code>${code}</code></pre>`;
    }
}
