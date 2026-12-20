import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";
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
   * @param _ctx - Shared CBS runtime context (unused). CBS 실행 컨텍스트입니다(미사용).
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param matcherArg - Current parser state and chat info. 현재 파서 상태와 채팅 정보입니다.
   * @param _args - Arguments passed after `::` (unused). `::` 뒤에 전달된 인자 목록입니다(미사용).
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    _ctx: CbsContext,
    _str: string,
    matcherArg: matcherArg,
    _args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const currentTriggerId =
        matcherArg.triggerId ?? get(CurrentTriggerIdStore);
      return currentTriggerId ?? "null";
    }
}
