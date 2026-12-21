import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{comment}}`.
 * `{{comment}}` CBS 함수입니다.
 */
export class CommentCbsFunction extends CbsFunction {
  readonly name = "comment";
  readonly alias = [];
  readonly description = "A comment CBS for commenting out code. unlike {{//}}, this one is displayed in the chat.\n\nUsage:: {{comment::this is a comment}}";

  /**
   * Runs `{{comment}}` and returns the result.
   * `{{comment}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      if (!matcherArg.displaying) return "";

      return `<div class="risu-comment">${args[0]}</div>`;
    }
}
