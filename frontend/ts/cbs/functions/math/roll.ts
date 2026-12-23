import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";
import { parseDiceNotation } from "./diceNotation";

/**
 * CBS function `{{roll}}`.
 * `{{roll}}` CBS 함수.
 */
export class RollCbsFunction extends CbsFunction {
  readonly name = "roll";
  readonly alias = [];
  readonly description =
    "Simulates rolling dice using standard RPG notation (XdY = X dice with Y sides each). Returns sum of all dice rolls. If no arguments, defaults to 1d6.\n\nUsage:: {{roll::2d6}} → random number 2-12, {{roll::20}} → random number 1-20";

  /**
   * Runs `{{roll}}` and returns the result.
   * `{{roll}}` 실행 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
    if (args.length === 0) return "1";

    const { num, sides } = parseDiceNotation(args[0]);
    if (Number.isNaN(num) || Number.isNaN(sides) || num < 1 || sides < 1) return "NaN";

    let total = 0;
    for (let i = 0; i < num; i++) {
      total += Math.floor(Math.random() * sides) + 1;
    }

    return total.toString();
  }
}
