import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";
import { get } from "svelte/store";
import { CurrentTriggerIdStore } from "../../../core/stores.svelte";

/**
 * CBS function `{{trigger_id}}`.
 * `{{trigger_id}}` CBS 함수입니다.
 */
export class TriggerIdCbsFunction extends CbsFunction {
  readonly name = "trigger_id";
  readonly alias = ["triggerid"];
  readonly description = 'Returns the ID value from the risu-id attribute of the clicked element that triggered the manual trigger. Returns "null" if no ID was provided.\n\nUsage:: {{trigger_id}}';

  /**
   * Runs `{{trigger_id}}` and returns the result.
   * `{{trigger_id}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const currentTriggerId =
        matcherArg.triggerId ?? get(CurrentTriggerIdStore);
      return currentTriggerId ?? "null";
    }
}
