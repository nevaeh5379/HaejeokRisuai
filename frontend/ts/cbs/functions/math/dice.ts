import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{dice}}`.
 * `{{dice}}` CBS 함수입니다.
 */
export class DiceCbsFunction extends CbsFunction {
  readonly name = "dice";
  readonly alias = [];
  readonly description = "Simulates dice rolling using standard RPG notation (XdY = X dice with Y sides each). Returns sum of all dice rolls.\n\nUsage:: {{dice::2d6}} → random number 2-12";

  /**
   * Runs `{{dice}}` and returns the result.
   * `{{dice}}`을 실행해 결과를 반환합니다.
   *
   * @param _ctx - Shared CBS runtime context (unused). CBS 실행 컨텍스트입니다(미사용).
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    _ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const notation = args[0].split("d");
      const num = Number(notation[0]);
      const sides = Number(notation[1]);
      if (isNaN(num) || isNaN(sides)) return "NaN";

      let total = 0;
      for (let i = 0; i < num; i++) {
        total += Math.floor(Math.random() * sides) + 1;
      }

      return total.toString();
    }
}
