import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{lorebook}}`.
 * `{{lorebook}}` CBS 함수입니다.
 */
export class LorebookCbsFunction extends CbsFunction {
  readonly name = "lorebook";
  readonly alias = ["worldinfo"];
  readonly description = "Returns all active lorebook entries as a JSON array. Combines character lorebook, chat-specific lorebook, and module lorebooks. Each entry is JSON.stringify'd.\n\nUsage:: {{lorebook}}";

  /**
   * Runs `{{lorebook}}` and returns the result.
   * `{{lorebook}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const achara = ctx.getSpeaker(matcherArg);
      const { room, chat } = ctx.getRoom(matcherArg);
      const characterLore = !achara ? [] : achara.globalLore;
      const chatLore = chat?.localLore ?? [];
      const fullLore = characterLore.concat(
        chatLore.concat(ctx.getModuleLorebooks(room, undefined, chat)),
      );
      return ctx.makeArray(
        fullLore.map((v) => {
          return JSON.stringify(v);
        }),
      );
    }
}
