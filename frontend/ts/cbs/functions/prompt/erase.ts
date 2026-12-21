import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";
import { readNestedRoot } from "./nestedText";

/**
 * Finds the index where the last sentence starts in `root`.
 * `root`에서 마지막 문장이 시작하는 인덱스를 찾습니다.
 *
 * @param root - Trimmed output text. 끝 공백이 제거된 출력 문자열입니다.
 * @returns Index to cut the text at. 문자열을 잘라낼 인덱스입니다.
 */
function findLastSentenceStart(root: string): number {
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
  if (trimPointer === -1) return 0;
  return sentenceEndFound ? trimPointer + 1 : trimPointer;
}

/**
 * CBS function `{{erase}}`.
 * `{{erase}}` CBS 함수입니다.
 */
export class EraseCbsFunction extends CbsFunction {
  readonly name = "erase";
  readonly alias = [];
  readonly description =
    "performs a backspace operation, removing the last sentence from the current output. Useful for correcting or modifying generated text dynamically.\n\nUsage:: hello world. what's in {{erase}} what's up → hello world. what's up";

  /**
   * Runs `{{erase}}` and returns the result.
   * `{{erase}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
    const root = readNestedRoot(matcherArg);
    if (!root) return "";

    const trimmed = root.trimEnd();
    const trimPointer = findLastSentenceStart(trimmed);
    matcherArg.setNestedRoot?.(trimmed.substring(0, trimPointer).trimEnd());
    return "";
  }
}
