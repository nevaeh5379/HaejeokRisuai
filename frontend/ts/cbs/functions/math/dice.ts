import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{dice}}`.
 * `{{dice}}` CBS 함수.
 */
export class DiceCbsFunction extends CbsFunction {
  readonly name = "dice";
  readonly alias = [];
  readonly description = "Simulates dice rolling using standard RPG notation (XdY = X dice with Y sides each). Returns sum of all dice rolls.\n\nUsage:: {{dice::2d6}} → random number 2-12";

  /**
   * Runs `{{dice}}` and returns the result.
   * `{{dice}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const notation = args[0].split("d");
      const num = Number(notation[0]);
      const sides = Number(notation[1]);
      if (Number.isNaN(num) || Number.isNaN(sides)) return "NaN";

      let total = 0;
      for (let i = 0; i < num; i++) {
        total += Math.floor(Math.random() * sides) + 1;
      }

      return total.toString();
    }
}
