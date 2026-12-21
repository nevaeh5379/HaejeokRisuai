import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";
import { readNestedRoot } from "./nestedText";

/**
 * Finds the index where the last whitespace-delimited word starts in `root`.
 * `root`에서 마지막 공백 구분 단어가 시작하는 인덱스를 찾습니다.
 *
 * @param root - Trimmed output text. 끝 공백이 제거된 출력 문자열입니다.
 * @returns Index to cut the text at. 문자열을 잘라낼 인덱스입니다.
 */
function findLastWordStart(root: string): number {
  let trimPointer = root.length - 1;
  for (; trimPointer >= 0; trimPointer--) {
    const char = root[trimPointer];
    if (trimPointer === 0) break;
    if (char === " " || char === "\n" || char === "\t") break;
  }
  return trimPointer === -1 ? 0 : trimPointer;
}

/**
 * CBS function `{{bkspc}}`.
 * `{{bkspc}}` CBS 함수입니다.
 */
export class BkspcCbsFunction extends CbsFunction {
  readonly name = "bkspc";
  readonly alias = [];
  readonly description =
    "Performs a backspace operation, removing the last word from the current output. Useful for correcting or modifying generated text dynamically.\n\nUsage:: hello world {{bkspc}} user → hello user";

  /**
   * Runs `{{bkspc}}` and returns the result.
   * `{{bkspc}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
    const root = readNestedRoot(matcherArg);
    if (!root) return "";

    const trimmed = root.trimEnd();
    const trimPointer = findLastWordStart(trimmed);
    matcherArg.setNestedRoot?.(trimmed.substring(0, trimPointer).trimEnd());
    return "";
  }
}
