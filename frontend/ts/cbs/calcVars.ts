import {
  getChatVar,
  getGlobalChatVar,
  type ChatVarTarget,
} from "../parser/chatVar.svelte";

const CHAT_VAR_PATTERN = /\$([a-zA-Z0-9_]+)/g;
const GLOBAL_VAR_PATTERN = /@([a-zA-Z0-9_]+)/g;

/**
 * Replaces variable tokens matching `pattern` with numeric strings (or `"0"` when not a number).
 * `pattern`에 일치하는 변수 토큰을 숫자 문자열(숫자가 아니면 `"0"`)로 치환함.
 *
 * @param expression - Expression text containing variable tokens. 변수 토큰이 포함된 수식 문자열.
 * @param pattern - Global regex whose first capture group is the variable name. 첫 번째 캡처 그룹이 변수 이름인 전역 정규식.
 * @param readValue - Function that returns the raw string value for a variable name. 변수 이름의 원본 문자열 값을 반환하는 함수.
 * @returns Expression with matching tokens replaced by numeric strings. 일치하는 토큰이 숫자로 치환된 수식.
 */
export function replaceNumericVars(
  expression: string,
  pattern: RegExp,
  readValue: (name: string) => string,
): string {
  return expression.replace(pattern, (_, name: string) => {
    const parsed = Number.parseFloat(readValue(name));
    return Number.isNaN(parsed) ? "0" : parsed.toString();
  });
}

/**
 * Replaces `$chatVar` and `@globalVar` tokens in a math expression with their numeric values.
 * 수식 문자열 안의 `$채팅변수`와 `@전역변수`를 각각의 숫자 값으로 치환함.
 *
 * @param expression - Raw expression string. 원본 수식 문자열.
 * @param target - Optional chat target for variable lookup. 변수 조회에 사용할 선택적 채팅 대상.
 * @param readChatVar - Optional custom getter for `$var` (for example, trigger local variables). `$var` 조회용 선택적 함수(예: 트리거 로컬 변수).
 * @returns Expression ready for {@link calcString}. {@link calcString}에 전달할 수식.
 */
export function substituteCalcVars(
  expression: string,
  target?: ChatVarTarget,
  readChatVar?: (name: string) => string,
): string {
  const withChatVars = expression.includes("$")
    ? replaceNumericVars(
        expression,
        CHAT_VAR_PATTERN,
        readChatVar ?? ((name) => getChatVar(name, target)),
      )
    : expression;
  return withChatVars.includes("@")
    ? replaceNumericVars(withChatVars, GLOBAL_VAR_PATTERN, (name) =>
        getGlobalChatVar(name, target),
      )
    : withChatVars;
}
