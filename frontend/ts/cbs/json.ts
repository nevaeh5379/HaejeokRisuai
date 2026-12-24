import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "@risuai/protocol/jsonValue.ts";

/**
 * Parses a JSON array string without throwing on malformed or non-array input.
 * 잘못된 JSON이나 배열이 아닌 입력에서도 예외를 발생시키지 않고 파싱함.
 *
 * @param text - Raw JSON array text. 원본 JSON 배열 텍스트.
 * @returns Parsed array, or `null` when input is not a valid JSON array. 파싱된 배열, 입력이 유효한 JSON 배열이 아니면 `null`.
 */
export function parseJsonArrayText(text: string): JsonValue[] | null {
  if (!text.trimStart().startsWith("[")) return null;

  try {
    const raw: unknown = JSON.parse(text);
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
  if (!text.trimStart().startsWith("{")) return null;

  try {
    const raw: unknown = JSON.parse(text);
    return parseJsonObject(raw);
  } catch {
    return null;
  }
}
