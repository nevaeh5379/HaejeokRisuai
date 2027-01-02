import type { z } from "zod";

/**
 * Parses raw JSON text into an unvalidated value, returning `null` when the
 * text is not valid JSON. Callers validate the result once with a concrete
 * Zod schema at the boundary.
 * JSON 텍스트를 검증되지 않은 값으로 파싱하며, 유효한 JSON이 아니면
 * `null`을 반환함. 호출자는 경계에서 구체적인 Zod 스키마로 결과를 한 번
 * 검증함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed value, or `null` on syntax error. 파싱된 값, 구문 오류 시 `null`.
 */
export function parseJsonText(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return null;
  }
}

/**
 * Reads a response body as unvalidated JSON and throws a {@link SyntaxError}
 * when the body is not valid JSON. Callers validate the result once with a
 * concrete Zod schema at the boundary.
 * 응답 본문을 검증되지 않은 JSON으로 읽으며, 유효한 JSON이 아니면
 * {@link SyntaxError}를 던짐. 호출자는 경계에서 구체적인 Zod
 * 스키마로 결과를 한 번 검증함.
 *
 * @param response - Fetch response object. Fetch 응답 객체.
 * @returns Parsed JSON value. 파싱된 JSON 값.
 */
export async function readRequiredJsonBody(response: Response): Promise<unknown> {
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
 * 값을 Zod 스키마로 파싱하며, 검증 실패 시 주어진 메시지로 일반
 * `Error`를 던짐.
 *
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @param value - Untrusted boundary value. 신뢰할 수 없는 경계 값.
 * @param message - Error message thrown on validation failure. 검증 실패 시 던질 오류 메시지.
 * @returns Validated domain value. 검증된 도메인 값.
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
 * Serializes an unknown error value for diagnostic messages, returning
 * `undefined` when JSON serialization fails or produces no text.
 * 진단 메시지용으로 미지 오류 값을 직렬화하며, JSON 직렬화에 실패하거나
 * 텍스트가 없으면 `undefined`를 반환함.
 *
 * @param error - Value to serialize. 직렬화할 값.
 * @returns JSON string, or `undefined`. JSON 문자열 또는 `undefined`.
 */
function stringifyErrorValue(error: unknown): string | undefined {
  try {
    return JSON.stringify(error);
  } catch {
    return undefined;
  }
}

/**
 * Formats an unknown error or error-detail value into a readable string.
 * 미지 오류 또는 오류 세부 값을 사람이 읽을 수 있는 문자열로 변환함.
 *
 * @param error - Caught error or response detail value. 포착한 오류 또는 응답 세부 값.
 * @returns Human-readable text representation. 사람이 읽을 수 있는 문자열 표현.
 */
export function formatBoundaryError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  const serialized = stringifyErrorValue(error);
  if (serialized !== undefined) return serialized;
  if (
    error === null ||
    error === undefined ||
    typeof error === "number" ||
    typeof error === "boolean" ||
    typeof error === "bigint" ||
    typeof error === "symbol"
  ) {
    return String(error);
  }
  return "[unserializable object]";
}
