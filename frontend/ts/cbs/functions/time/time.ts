import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{time}}`.
 * `{{time}}` CBS 함수입니다.
 */
export class TimeCbsFunction extends CbsFunction {
  readonly name = "time";
  readonly alias = [];
  readonly description = "Formats date/time using custom format string. No arguments returns h:m:s. First argument is format string, optional second argument is unix timestamp.\n\nUsage:: {{date::YYYY-MM-DD}} or {{date::HH:mm:ss::1640995200000}}";

  /**
   * Runs `{{time}}` and returns the result.
   * `{{time}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      if (args.length === 0) {
        const now = new Date();
        return `${now.getHours()}:${now.getMinutes()}:${now.getSeconds()}`;
      }
      const secondParam = args[1];
      let t = 0;
      if (secondParam) {
        t = Number(secondParam) / 1000;
        if (isNaN(t)) t = 0;
      }
      return ctx.dateTimeFormat(args[0], t);
    }
}
