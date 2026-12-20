import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{erase}}`.
 * `{{erase}}` CBS 함수입니다.
 */
export class EraseCbsFunction extends CbsFunction {
  readonly name = "erase";
  readonly alias = [];
  readonly description = "performs a backspace operation, removing the last sentence from the current output. Useful for correcting or modifying generated text dynamically.\n\nUsage:: hello world. what's in {{erase}} what's up → hello world. what's up";

  /**
   * Runs `{{erase}}` and returns the result.
   * `{{erase}}`을 실행해 결과를 반환합니다.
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
      let root = matcherArg?.getNested?.()?.[0];
      if (!root) return "";

      root = root.trimEnd();

      let trimPointer = root.length - 1;
      let sentenceEndFound = false;

      for (; trimPointer >= 0; trimPointer--) {
        const char = root[trimPointer];
        if (char === "." || char === "!" || char === "?" || char === "\n") {
          sentenceEndFound = true;
          break;
        }
        if (trimPointer === 0) break;
      }

      if (trimPointer === -1) trimPointer = 0;
      else if (sentenceEndFound) trimPointer += 1;

      matcherArg?.setNestedRoot?.(root.substring(0, trimPointer).trimEnd());
      return "";
    }
}
