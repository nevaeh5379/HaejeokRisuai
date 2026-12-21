import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{makedict}}`.
 * `{{makedict}}` CBS 함수입니다.
 */
export class MakeDictCbsFunction extends CbsFunction {
  readonly name = "makedict";
  readonly alias = ["dict", "d", "makedict", "makeobject", "object", "o"];
  readonly description = 'Creates a JSON object from key=value pair arguments. Each argument should be in "key=value" format. Invalid pairs are ignored.\n\nUsage:: {{makedict::name=John::age=25}} → {"name":"John","age":"25"}';

  /**
   * Runs `{{makedict}}` and returns the result.
   * `{{makedict}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const out: Record<string, string> = {};
      for (let i = 0; i < args.length; i++) {
        const current = args[i];
        const firstEqual = current.indexOf("=");
        if (firstEqual === -1) continue;

        const key = current.substring(0, firstEqual);
        const value = current.substring(firstEqual + 1);
        out[key] = value;
      }
      return JSON.stringify(out);
    }
}
