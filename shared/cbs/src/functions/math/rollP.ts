import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";
import { parseDiceNotation } from "./diceNotation";

/**
 * CBS function `{{rollp}}`.
 * `{{rollp}}` CBS 함수.
 */
export class RollPCbsFunction extends CbsFunction {
  readonly name = "rollp";
  readonly alias = ["rollpick"];
  readonly description =
    "Simulates rolling dice using standard RPG notation (XdY = X dice with Y sides each). Returns sum of all dice rolls. If no arguments, defaults to 1d6. Unlike {{roll}}, uses a hash-based randomization based on chat ID and character ID for consistent results across messages.\n\nUsage:: {{rollp::2d6}} → random number 2-12, {{rollp::20}} → random number 1-20";

  /**
   * Runs `{{rollp}}` and returns the result.
   * `{{rollp}}` 실행 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
    if (args.length === 0) return "1";

    const { num, sides } = parseDiceNotation(args[0]);
    if (Number.isNaN(num) || Number.isNaN(sides) || num < 1 || sides < 1) return "NaN";

    let total = 0;
    for (let i = 0; i < num; i++) {
      const { room: selchar, chat: selChat } = ctx.getRoom(matcherArg);
      if (!selchar || !selChat) continue;
      const cid = selChat.message.length + i * 15;
      const hashRand = ctx.pickHashRand(cid, selchar.chaId + selChat.id);
      total += Math.floor(hashRand * sides) + 1;
    }

    return total.toString();
  }
}
