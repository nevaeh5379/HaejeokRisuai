import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{moduleenabled}}`.
 * `{{moduleenabled}}` CBS 함수입니다.
 */
export class ModuleEnabledCbsFunction extends CbsFunction {
  readonly name = "moduleenabled";
  readonly alias = ["module_enabled"];
  readonly description = 'Checks if a module with the specified namespace is currently enabled/loaded. Returns "1" if found, "0" otherwise.\n\nUsage:: {{moduleenabled::mymodule}}';

  /**
   * Runs `{{moduleenabled}}` and returns the result.
   * `{{moduleenabled}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      const modules = ctx.getModules(ctx.getRoom(matcherArg).room);
      for (const module of modules) {
        if (module.namespace === args[0]) return "1";
      }

      return "0";
    }
}
