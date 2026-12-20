import type { z } from "zod";
import { type JsonValue } from "@risuai/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "@risuai/protocol/jsonValue.ts";

/**
 * Parses raw JSON text into a {@link JsonValue}, returning `null` when the
 * text is not valid JSON.
 *
 * (KO) JSON 텍스트를 {@link JsonValue}로 파싱하며, 유효한 JSON이 아니면
 * `null`을 반환합니다.
 */
export function parseJsonText(text: string): JsonValue | null {
  try {
    const value: unknown = JSON.parse(text);
    return parseJsonValue(value);
  } catch {
    return null;
  }
}

/**
 * Reads a response body as JSON, returning `null` when the body cannot be
 * read or is not valid JSON. Never throws.
 *
 * (KO) 응답 본문을 JSON으로 읽으며, 본인을 읽을 수 없거나 유효한 JSON이
 * 아니면 `null`을 반환합니다. 절대 던지지 않습니다.
 */
export async function readJsonBody(
  response: Response,
): Promise<JsonValue | null> {
  try {
    const text = await response.text();
    if (!text.trim()) return null;
    return parseJsonText(text);
  } catch {
    return null;
  }
}

/**
 * Reads a response body as JSON and throws a {@link SyntaxError} when the
 * body is not valid JSON.
 *
 * (KO) 응답 본문을 JSON으로 읽으며, 유효한 JSON이 아니면
 * {@link SyntaxError}를 던집니다.
 */
export async function readRequiredJsonBody(
  response: Response,
): Promise<JsonValue> {
  const text = await response.text();
  const value = parseJsonText(text);
  if (value === null) {
    throw new SyntaxError("The server returned an invalid JSON body.");
  }

  return value;
}

/**
 * Parses a value with a Zod schema, throwing a plain `Error` with the given
 * message when validation fails.
 *
 * (KO) 값을 Zod 스키마로 파싱하며, 검증 실패 시 주어진 메시지로 일반
 * `Error`를 던집니다.
 */
export function parseSchema<T>(
  schema: z.ZodType<T>,
  value: unknown,
  message: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(message);
  return result.data;
}

/**
 * Extracts the human-readable `error` message from a parsed JSON error
 * body, falling back to the given message.
 *
 * (KO) 파싱된 JSON 에러 본문에서 사람이 읽을 수 있는 `error` 메시지를
 * 추출하고, 없으면 주어진 메시지를 대체 값으로 사용합니다.
 */
export function errorBodyMessage(
  body: JsonValue | null,
  fallback: string,
): string {
  const record = parseJsonObject(body);
  const error = record?.error;
  if (typeof error === "string" && error) return error;
  return fallback;
}

/**
 * Extracts the machine-readable `code` field from a parsed JSON error
 * body, falling back to the given code.
 *
 * (KO) 파싱된 JSON 에러 본문에서 기계 판독 가능한 `code` 필드를 추출하고,
 * 없으면 주어진 코드를 대체 값으로 사용합니다.
 */
export function errorBodyCode(
  body: JsonValue | null,
  fallback: string,
): string {
  const record = parseJsonObject(body);
  const code = record?.code;
  if (typeof code === "string" && code) return code;
  return fallback;
}

/**
 * Extracts an optional non-negative safe-integer `expectedOffset` field
 * from a parsed JSON error body.
 *
 * (KO) 파싱된 JSON 에러 본문에서 선택적 음수가 아닌 안전 정수
 * `expectedOffset` 필드를 추출합니다.
 */
export function errorBodyExpectedOffset(
  body: JsonValue | null,
): number | undefined {
  const record = parseJsonObject(body);
  const offset = record?.expectedOffset;
  if (
    typeof offset === "number" &&
    Number.isSafeInteger(offset) &&
    offset >= 0
  ) {
    return offset;
  }

  return undefined;
}