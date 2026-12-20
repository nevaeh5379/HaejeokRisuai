import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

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
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param matcherArg - Current parser state and chat info. 현재 파서 상태와 채팅 정보입니다.
   * @param _args - Arguments passed after `::` (unused). `::` 뒤에 전달된 인자 목록입니다(미사용).
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    matcherArg: matcherArg,
    _args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const achara = ctx.getSpeaker(matcherArg);
      const { room, chat } = ctx.getRoom(matcherArg);
      const characterLore = !achara ? [] : (achara.globalLore ?? []);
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
