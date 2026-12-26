import { substituteCalcVarsWithReader } from "@risuai/cbs";
import {
  getChatVar,
  getGlobalChatVar,
  type ChatVarTarget,
} from "../parser/chatVar.svelte";

export { replaceNumericVars } from "@risuai/cbs";

/**
 * Replaces `$chatVar` and `@globalVar` tokens in a math expression with their numeric values
 * using the frontend SQL-backed chat variable store.
 * 프론트엔드 SQL 기반 채팅 변수 저장소를 사용해 수식 문자열 안의 `$채팅변수`와 `@전역변수`를 숫자 값으로 치환함.
 *
 * @param expression - Raw expression string. 원본 수식 문자열.
 * @param target - Optional chat target for variable lookup. 변수 조회에 사용할 선택적 채팅 대상.
 * @param readChatVar - Optional custom getter for `$var` (for example, trigger local variables). `$var` 조회용 선택적 함수(예: 트리거 로컬 변수).
 * @returns Expression ready for `calcString`. `calcString`에 전달할 수식.
 */
export function substituteCalcVars(
  expression: string,
  target?: ChatVarTarget,
  readChatVar?: (name: string) => string,
): string {
  return substituteCalcVarsWithReader(expression, {
    getChatVar: readChatVar ?? ((name) => getChatVar(name, target)),
    getGlobalChatVar: (name) => getGlobalChatVar(name, target),
  });
}
