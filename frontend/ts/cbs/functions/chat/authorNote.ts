import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{authornote}}`.
 * `{{authornote}}` CBS 함수입니다.
 */
export class AuthorNoteCbsFunction extends CbsFunction {
  readonly name = "authornote";
  readonly alias = ["author_note"];
  readonly description = "Returns the author's note for the current chat. Falls back to the default author's note text from the prompt template if the chat doesn't have a custom one. The text is processed through the chat parser for variable substitution.\n\nUsage:: {{authornote}}";

  /**
   * Runs `{{authornote}}` and returns the result.
   * `{{authornote}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const db = ctx.getPresetSettings();
      const { chat } = ctx.getRoom(matcherArg);
      const raw =
        matcherArg.authorNoteContent ??
        (chat?.globalAuthorNoteId === undefined ? chat?.note : "");
      if (raw) return ctx.risuChatParser(raw, matcherArg);

      const template = db.promptTemplate;
      if (template) {
        for (const v of template) {
          if (v.type === "authornote" && v.defaultText) {
            return ctx.risuChatParser(v.defaultText, matcherArg);
          }
        }
      }

      return "";
    }
}
