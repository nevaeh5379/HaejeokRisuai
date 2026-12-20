import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{pick}}`.
 * `{{pick}}` CBS 함수입니다.
 */
export class PickCbsFunction extends CbsFunction {
  readonly name = "pick";
  readonly alias = [];
  readonly description = 'Returns a random number between 0 and 1 if no arguments. With one argument, returns a random element from the provided array or string split by commas/colons. With multiple arguments, returns a random argument. unlike {{random}}, uses a hash-based randomization based on chat ID and character ID for consistent results across messages.\n\nUsage:: {{pick}} or {{pick::a,b,c}} → "b"';

  /**
   * Runs `{{pick}}` and returns the result.
   * `{{pick}}`을 실행해 결과를 반환합니다.
   *
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param matcherArg - Current parser state and chat info. 현재 파서 상태와 채팅 정보입니다.
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const { room: selchar, chat: selChat } = ctx.getRoom(matcherArg);
      if (!selchar || !selChat) return ctx.pickRandomItem(matcherArg, args, 0);
      const cid = selChat.message.length;
      const hashRand = ctx.pickHashRand(cid, selchar.chaId + (selChat.id ?? ""));
      return ctx.pickRandomItem(matcherArg, args, hashRand);
    }
}
