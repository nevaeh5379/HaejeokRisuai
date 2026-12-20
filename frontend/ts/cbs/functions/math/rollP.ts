import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{rollp}}`.
 * `{{rollp}}` CBS 함수입니다.
 */
export class RollPCbsFunction extends CbsFunction {
  readonly name = "rollp";
  readonly alias = ["rollpick"];
  readonly description = "Simulates rolling dice using standard RPG notation (XdY = X dice with Y sides each). Returns sum of all dice rolls. If no arguments, defaults to 1d6. Unlike {{roll}}, uses a hash-based randomization based on chat ID and character ID for consistent results across messages.\n\nUsage:: {{rollp::2d6}} → random number 2-12, {{rollp::20}} → random number 1-20";

  /**
   * Runs `{{rollp}}` and returns the result.
   * `{{rollp}}`을 실행해 결과를 반환합니다.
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
      if (args.length === 0) return "1";

      const notation = args[0].split("d");
      let num = 1;
      let sides = 6;
      if (notation.length === 2) {
        num = Number(notation[0] || 1);
        sides = Number(notation[1] || 6);
      } else if (notation.length === 1) sides = Number(notation[0]);

      if (isNaN(num) || isNaN(sides) || num < 1 || sides < 1) return "NaN";

      let total = 0;
      for (let i = 0; i < num; i++) {
        const { room: selchar, chat: selChat } = ctx.getRoom(matcherArg);
        if (!selchar || !selChat) continue;
        const cid = selChat.message.length + i * 15;
        const hashRand = ctx.pickHashRand(cid, selchar.chaId + (selChat.id ?? ""));
        total += Math.floor(hashRand * sides) + 1;
      }

      return total.toString();
    }
}
