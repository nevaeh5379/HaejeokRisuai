import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";
import { LLMFlags, LLMFormat } from "../../../model/types";

/**
 * CBS function `{{prefillsupported}}`.
 * `{{prefillsupported}}` CBS 함수입니다.
 */
export class PrefillSupportedCbsFunction extends CbsFunction {
  readonly name = "prefillsupported";
  readonly alias = ["prefill_supported", "prefill"];
  readonly description = 'Returns "1" if the current AI model supports prefill functionality (like Claude models), "0" otherwise. Prefill allows pre-filling the assistant\'s response start.\n\nUsage:: {{prefillsupported}}';

  /**
   * Runs `{{prefillsupported}}` and returns the result.
   * `{{prefillsupported}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx]: CbsExecuteParams): RegisterCallbackResult {
      const db = ctx.getPresetSettings();
      const modelInfo = ctx.getModelInfo(db.aiModel);
      if (
        modelInfo.format === LLMFormat.Anthropic ||
        modelInfo.format === LLMFormat.AnthropicLegacy
      ) {
        return modelInfo.flags.includes(LLMFlags.hasPrefill) ? "1" : "0";
      }

      return db.aiModel.startsWith("claude") ? "1" : "0";
    }
}
