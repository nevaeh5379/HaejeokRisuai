import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{range}}`.
 * `{{range}}` CBS 함수입니다.
 */
export class RangeCbsFunction extends CbsFunction {
  readonly name = "range";
  readonly alias = [];
  readonly description = "Creates a JSON array of sequential numbers. Single argument: 0 to N-1. Two arguments: start to end-1. Three arguments: start to end-1 with step.\n\nUsage:: {{range::[5]}} → [0,1,2,3,4] or {{range::[2,8,2]}} → [2,4,6]";

  /**
   * Runs `{{range}}` and returns the result.
   * `{{range}}`을 실행해 결과를 반환합니다.
   *
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const arr = ctx.parseArray(args[0]);
      const start = arr.length > 1 ? Number(arr[0]) : 0;
      const end = arr.length > 1 ? Number(arr[1]) : Number(arr[0]);
      const step = arr.length > 2 ? Number(arr[2]) : 1;
      const out: string[] = [];

      for (let i = start; i < end; i += step) out.push(i.toString());

      return ctx.makeArray(out);
    }
}
