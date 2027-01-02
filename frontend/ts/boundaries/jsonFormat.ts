/**
 * Formats JSON text with two-space indentation when parseable.
 * 파싱 가능한 경우 JSON 텍스트를 두 칸 들여쓰기로 포맷함.
 *
 * @param text - Raw JSON text. 원본 JSON 텍스트.
 * @returns Pretty-printed JSON string. 들여쓰기된 JSON 문자열.
 */
export function formatJsonText(text: string): string {
  const parsed: unknown = JSON.parse(text);
  return JSON.stringify(parsed, null, 2);
}

/**
 * Formats JSON text with two-space indentation, returning the original text on syntax errors.
 * JSON 텍스트를 두 칸 들여쓰기로 포맷하며, 구문 오류 시 원문을 반환함.
 *
 * @param text - Raw JSON text. 원본 JSON 텍스트.
 * @returns Pretty-printed JSON or original text. 들여쓰기된 JSON 또는 원본 텍스트.
 */
export function beautifyJsonText(text: string): string {
  try {
    return formatJsonText(text);
  } catch {
    return text;
  }
}

/**
 * Parses a JSON object for interactive JSON tree viewers.
 * 대화형 JSON 트리 뷰어용 JSON 객체를 파싱함.
 *
 * @param text - Raw JSON text. 원본 JSON 텍스트.
 * @param invalidMessage - Error message thrown when the payload is not an object. 페이로드가 객체가 아닐 때 던질 오류 메시지.
 * @returns Parsed non-null object. 파싱된 null이 아닌 객체.
 */
export function parseViewerJsonObject(
  text: string,
  invalidMessage: string,
): object {
  const value: unknown = JSON.parse(text);
  if (value === null || typeof value !== "object") {
    throw new Error(invalidMessage);
  }
  return value;
}
