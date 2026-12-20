import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{element}}`.
 * `{{element}}` CBS 함수입니다.
 */
export class ElementCbsFunction extends CbsFunction {
  readonly name = "element";
  readonly alias = ["ele"];
  readonly description = 'Retrieves a deeply nested element from a JSON structure using multiple keys/indices. Traverses the object path step by step. Returns "null" if any step fails.\n\nUsage:: {{element::{"user":{"name":"John"}}::user::name}} → John';

  /**
   * Runs `{{element}}` and returns the result.
   * `{{element}}`을 실행해 결과를 반환합니다.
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
      try {
        const agmts = args.slice(1);
        let current = args[0];
        for (const arg of agmts) {
          const parsed = JSON.parse(current);
          if (
            parsed === null ||
            (typeof parsed !== "object" && !Array.isArray(parsed))
          ) {
            return "null";
          }

          current = parsed[arg];
          if (!current) return "null";
        }
        return current;
      } catch (error) {
        return "null";
      }
    }
}
