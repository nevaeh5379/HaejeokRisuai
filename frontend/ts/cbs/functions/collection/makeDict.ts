import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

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
   * @param _ctx - Shared CBS runtime context (unused). CBS 실행 컨텍스트입니다(미사용).
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    _ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const out: Record<string, string> = {};
      for (let i = 0; i < args.length; i++) {
        const current = args[i];
        const firstEqual = current.indexOf("=");
        if (firstEqual === -1) continue;

        const key = current.substring(0, firstEqual);
        const value = current.substring(firstEqual + 1);
        out[key] = value ?? "null";
      }
      return JSON.stringify(out);
    }
}
