const CHAT_VAR_PATTERN = /\$([a-zA-Z0-9_]+)/g;
const GLOBAL_VAR_PATTERN = /@([a-zA-Z0-9_]+)/g;

export type CalcVarReader = {
  getChatVar: (name: string) => string;
  getGlobalChatVar: (name: string) => string;
};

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
 * Replaces `$chatVar` and `@globalVar` tokens in a math expression using injected variable readers.
 * 주입된 변수 조회 함수를 사용해 수식 문자열 안의 `$채팅변수`와 `@전역변수`를 숫자 값으로 치환함.
 *
 * @param expression - Raw expression string. 원본 수식 문자열.
 * @param reader - Variable lookup callbacks for `$var` and `@var`. `$var`와 `@var` 조회 콜백.
 * @returns Expression ready for `calcString`. `calcString`에 전달할 수식.
 */
export function substituteCalcVarsWithReader(
  expression: string,
  reader: CalcVarReader,
): string {
  const withChatVars = expression.includes("$")
    ? replaceNumericVars(expression, CHAT_VAR_PATTERN, reader.getChatVar)
    : expression;
  return withChatVars.includes("@")
    ? replaceNumericVars(
        withChatVars,
        GLOBAL_VAR_PATTERN,
        reader.getGlobalChatVar,
      )
    : withChatVars;
}
