import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{personality}}`.
 * `{{personality}}` CBS 함수입니다.
 */
export class PersonalityCbsFunction extends CbsFunction {
  readonly name = "personality";
  readonly alias = ["charpersona"];
  readonly description = "Returns the personality field of the current character. The text is processed through the chat parser for variable substitution. Returns empty string for group chats.\n\nUsage:: {{personality}}";

  /**
   * Runs `{{personality}}` and returns the result.
   * `{{personality}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const achara = ctx.getSpeaker(matcherArg);
      if (!achara) return "";

      return ctx.risuChatParser(achara.personality, matcherArg);
    }
}
