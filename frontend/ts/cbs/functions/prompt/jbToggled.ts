import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{jbtoggled}}`.
 * `{{jbtoggled}}` CBS 함수입니다.
 */
export class JbToggledCbsFunction extends CbsFunction {
  readonly name = "jbtoggled";
  readonly alias = [];
  readonly description = 'Returns "1" if the jailbreak prompt is currently enabled/toggled on, "0" if disabled. Reflects the global jailbreak toggle state.\n\nUsage:: {{jbtoggled}}';

  /**
   * Runs `{{jbtoggled}}` and returns the result.
   * `{{jbtoggled}}`을 실행해 결과를 반환합니다.
   *
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param _args - Arguments passed after `::` (unused). `::` 뒤에 전달된 인자 목록입니다(미사용).
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    _args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const db = ctx.getSettings();
      return db.jailbreakToggle ? "1" : "0";
    }
}
