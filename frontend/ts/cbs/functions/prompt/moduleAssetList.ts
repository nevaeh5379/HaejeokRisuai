import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{moduleassetlist}}`.
 * `{{moduleassetlist}}` CBS 함수입니다.
 */
export class ModuleAssetListCbsFunction extends CbsFunction {
  readonly name = "moduleassetlist";
  readonly alias = ["module_assetlist"];
  readonly description = "Returns a JSON array of asset names for the specified module namespace. Returns empty string if module not found.\n\nUsage:: {{moduleassetlist::mymodule}}";

  /**
   * Runs `{{moduleassetlist}}` and returns the result.
   * `{{moduleassetlist}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      const module = ctx.getModules(ctx.getRoom(matcherArg).room).find((f) => {
        return f.namespace === args[0];
      });
      if (!module) return "";

      return ctx.makeArray(
        (module.assets ?? []).map((f) => {
          return f[0];
        }),
      );
    }
}
