import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{axmodel}}`.
 * `{{axmodel}}` CBS 함수.
 */
export class AxModelCbsFunction extends CbsFunction {
  readonly name = "axmodel";
  readonly alias = [];
  readonly description = "Returns the currently selected sub/auxiliary model ID. Used for specialized tasks like embedding or secondary processing. For custom models, returns the model name.\n\nUsage:: {{axmodel}}";

  /**
   * Runs `{{axmodel}}` and returns the result.
   * `{{axmodel}}` 실행 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx]: CbsExecuteParams): RegisterCallbackResult {
      const db = ctx.getPresetSettings();
      if (db.subModel?.startsWith("xcustom:::")) {
        return ctx.getModelInfo(db.subModel).name;
      }
      return db.subModel;
    }
}
