import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "@risuai/protocol/jsonValue.ts";

/**
 * Returns the char code of the first non-whitespace character in `text`,
 * or `-1` if `text` is empty or whitespace-only.
 * `text`에서 공백이 아닌 첫 문자의 문자 코드를 반환하며, 비어 있거나 공백뿐이면 `-1`을 반환함.
 *
 * @param text - Input text. 입력 문자열.
 * @returns First non-whitespace char code or `-1`. 공백이 아닌 첫 문자 코드 또는 `-1`.
 */
function firstNonWhitespaceCode(text: string): number {
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code > 32) return code;
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13) return code;
  }
  return -1;
}

/**
 * Parses a JSON array string without throwing on malformed or non-array input.
 * 잘못된 JSON이나 배열이 아닌 입력에서도 예외를 발생시키지 않고 파싱함.
 *
 * @param text - Raw JSON array text. 원본 JSON 배열 텍스트.
 * @returns Parsed array, or `null` when input is not a valid JSON array. 파싱된 배열, 입력이 유효한 JSON 배열이 아니면 `null`.
 */
export function parseJsonArrayText(text: string): JsonValue[] | null {
  if (firstNonWhitespaceCode(text) !== 91 /* '[' */) return null;

  try {
    const raw: unknown = JSON.parse(text);
    if (!Array.isArray(raw)) return null;
    const parsed = parseJsonValue(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parses a JSON object string without throwing on malformed or non-object input.
 * 잘못된 JSON이나 객체가 아닌 입력에서도 예외를 발생시키지 않고 파싱함.
 *
 * @param text - Raw JSON object text. 원본 JSON 객체 텍스트.
 * @returns Parsed object, or `null` when input is not a valid JSON object. 파싱된 객체, 입력이 유효한 JSON 객체가 아니면 `null`.
 */
export function parseJsonObjectText(text: string): JsonObject | null {
  if (firstNonWhitespaceCode(text) !== 123 /* '{' */) return null;

  try {
    const raw: unknown = JSON.parse(text);
    return parseJsonObject(raw);
  } catch {
    return null;
  }
}
