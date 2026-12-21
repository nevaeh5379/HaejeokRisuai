import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{globalnote}}`.
 * `{{globalnote}}` CBS 함수입니다.
 */
export class GlobalNoteCbsFunction extends CbsFunction {
  readonly name = "globalnote";
  readonly alias = ["globalnote", "systemnote", "ujb"];
  readonly description = "Returns the global note (also called system note) that is appended to prompts. The text is processed through the chat parser for variable substitution.\n\nUsage:: {{globalnote}}";

  /**
   * Runs `{{globalnote}}` and returns the result.
   * `{{globalnote}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const db = ctx.getPresetSettings();
      return ctx.risuChatParser(db.globalNote, matcherArg);
    }
}
