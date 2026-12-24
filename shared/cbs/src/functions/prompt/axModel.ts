import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

let axModelOverride: string | undefined;

/**
 * Runs a synchronous CBS parse in which `{{axmodel}}` reports `model`, the
 * auxiliary model a module or bundle actually requests with.
 *
 * 모듈이나 번들이 실제로 요청하는 보조 모델이 `{{axmodel}}`에 반환되도록
 * 동기 CBS 파싱을 실행함.
 */
export function withAxModel<T>(model: string | undefined, parse: () => T): T {
  if (!model) return parse();
  const previous = axModelOverride;
  axModelOverride = model;
  try {
    return parse();
  } finally {
    axModelOverride = previous;
  }
}

/**
 * CBS function `{{axmodel}}`.
 * `{{axmodel}}` CBS 함수.
 */
export class AxModelCbsFunction extends CbsFunction {
  readonly name = "axmodel";
  readonly alias = [];
  readonly description = "Returns the currently selected sub/auxiliary model ID. Used for specialized tasks like embedding or secondary processing. Inside a module's Lua, triggers or lorebooks read by Lua, returns the auxiliary model of that module or bundle. For custom models, returns the model name.\n\nUsage:: {{axmodel}}";

  /**
   * Runs `{{axmodel}}` and returns the result.
   * `{{axmodel}}` 실행 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx]: CbsExecuteParams): RegisterCallbackResult {
      const db = ctx.getPresetSettings();
      const subModel = axModelOverride || db.subModel;
      if (subModel?.startsWith("xcustom:::")) {
        return ctx.getModelInfo(subModel).name;
      }
      return subModel;
    }
}
