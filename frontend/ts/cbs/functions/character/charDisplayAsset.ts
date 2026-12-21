import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{chardisplayasset}}`.
 * `{{chardisplayasset}}` CBS 함수입니다.
 */
export class CharDisplayAssetCbsFunction extends CbsFunction {
  readonly name = "chardisplayasset";
  readonly alias = [];
  readonly description = "Returns a JSON array of character display asset names, filtered by prebuilt asset exclusion settings. Only includes assets not in the exclude list.\n\nUsage:: {{chardisplayasset}}";

  /**
   * Runs `{{chardisplayasset}}` and returns the result.
   * `{{chardisplayasset}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const selchar = ctx.getSpeaker(matcherArg);
      if (!selchar || !selchar.prebuiltAssetCommand) {
        return ctx.makeArray([]);
      }

      const excludes = selchar.prebuiltAssetExclude ?? [];
      const arr = (selchar.additionalAssets ?? []).filter((f) => {
        return !excludes.includes(f[1]);
      });

      return ctx.makeArray(
        arr.map((f) => {
          return f[0];
        }),
      );
    }
}
