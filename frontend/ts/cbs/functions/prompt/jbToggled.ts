import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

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
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx]: CbsExecuteParams): RegisterCallbackResult {
      const db = ctx.getSettings();
      return db.jailbreakToggle ? "1" : "0";
    }
}
