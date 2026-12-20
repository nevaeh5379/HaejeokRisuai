import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{filter}}`.
 * `{{filter}}` CBS 함수입니다.
 */
export class FilterCbsFunction extends CbsFunction {
  readonly name = "filter";
  readonly alias = [];
  readonly description = 'Filters a JSON array based on the specified filter type. "all": removes empty and duplicates, "nonempty": removes empty only, "unique": removes duplicates only.\n\nUsage:: {{filter::["a","","a"]::unique}} → ["a",""]';

  /**
   * Runs `{{filter}}` and returns the result.
   * `{{filter}}`을 실행해 결과를 반환합니다.
   *
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const array = ctx.parseArray(args[0]);
      const filterTypes = ["all", "nonempty", "unique"];
      let filterType = filterTypes.indexOf(args[1]);
      if (filterType === -1) filterType = 0;

      return ctx.makeArray(
        array.filter((f, i) => {
          switch (filterType) {
            case 0:
              return f !== "" && i === array.indexOf(f);
            case 1:
              return f !== "";
            case 2:
              return i === array.indexOf(f);
          }
        }),
      );
    }
}
