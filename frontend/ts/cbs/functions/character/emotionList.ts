import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{emotionlist}}`.
 * `{{emotionlist}}` CBS 함수입니다.
 */
export class EmotionListCbsFunction extends CbsFunction {
  readonly name = "emotionlist";
  readonly alias = [];
  readonly description = "Returns a JSON array of emotion image names available for the current character. Only includes the names, not the actual image data. Returns empty string if no character or no emotions.\n\nUsage:: {{emotionlist}}";

  /**
   * Runs `{{emotionlist}}` and returns the result.
   * `{{emotionlist}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const selchar = ctx.getSpeaker(matcherArg);
      if (!selchar) return "";

      return ctx.makeArray(
        selchar.emotionImages.map((f) => {
          return f[0];
        }),
      );
    }
}
