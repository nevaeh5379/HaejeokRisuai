import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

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
   * @param _ctx - Shared CBS runtime context (unused). CBS 실행 컨텍스트입니다(미사용).
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    _ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const code = args[args.length - 1]
        .replace(/\"/g, "&quot;")
        .replace(/\'/g, "&#39;")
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
