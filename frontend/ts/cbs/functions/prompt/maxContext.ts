import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{maxcontext}}`.
 * `{{maxcontext}}` CBS 함수입니다.
 */
export class MaxContextCbsFunction extends CbsFunction {
  readonly name = "maxcontext";
  readonly alias = [];
  readonly description = 'Returns the maximum context length setting as a string (e.g., "4096", "8192"). This is the token limit for the current model configuration.\n\nUsage:: {{maxcontext}}';

  /**
   * Runs `{{maxcontext}}` and returns the result.
   * `{{maxcontext}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx]: CbsExecuteParams): RegisterCallbackResult {
      const db = ctx.getPresetSettings();
      return db.maxContext.toString();
    }
}
