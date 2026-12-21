import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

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
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      const { room: selchar, chat: selChat } = ctx.getRoom(matcherArg);
      if (!selchar || !selChat) return ctx.pickRandomItem(matcherArg, args, 0);
      const cid = selChat.message.length;
      const hashRand = ctx.pickHashRand(cid, selchar.chaId + selChat.id);
      return ctx.pickRandomItem(matcherArg, args, hashRand);
    }
}
