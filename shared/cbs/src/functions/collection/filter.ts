import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{filter}}`.
 * `{{filter}}` CBS 함수.
 */
export class FilterCbsFunction extends CbsFunction {
  readonly name = "filter";
  readonly alias = [];
  readonly description = 'Filters a JSON array based on the specified filter type. "all": removes empty and duplicates, "nonempty": removes empty only, "unique": removes duplicates only.\n\nUsage:: {{filter::["a","","a"]::unique}} → ["a",""]';

  /**
   * Runs `{{filter}}` and returns the result.
   * `{{filter}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const array = Array.from(ctx.parseArray(args[0]));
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
