import { z } from "zod";

export const errorBodySchema = z.strictObject({
  error: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  expectedOffset: z.number().optional(),
  currentRevision: z.number().optional(),
});

/**
 * Validated server error body fields used by client error handling.
 * 클라이언트 에러 처리에 사용하는 검증된 서버 에러 본문 필드.
 */
export type ErrorBody = z.infer<typeof errorBodySchema>;

/**
 * Parses raw JSON text into an unvalidated value, returning `null` when the
 * text is not valid JSON. Callers validate the result once with a concrete
 * Zod schema at the boundary.
 *
 * JSON 텍스트를 검증되지 않은 값으로 파싱하며, 유효한 JSON이 아니면
 * `null`을 반환함. 호출자는 경계에서 구체적인 Zod 스키마로 결과를 한 번
 * 검증함.
 */
export function parseJsonText(text: string): unknown | null {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return null;
  }
}

/**
 * Reads a response body once and validates it against `errorBodySchema`,
 * returning `null` when the body cannot be read, is not valid JSON, or does
 * not match the error body shape. Never throws.
 *
 * 응답 본문을 한 번 읽어 `errorBodySchema`로 검증하며, 본문을 읽을 수 없거나
 * 유효한 JSON이 아니거나 에러 본문 형태가 아니면 `null`을 반환함. 예외를 던지지 않음.
 */
export async function readErrorBody(
  response: Response,
): Promise<ErrorBody | null> {
  try {
    const text = await response.text();
    if (!text.trim()) return null;
    const result = errorBodySchema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/**
 * Reads a response body as unvalidated JSON and throws a {@link SyntaxError}
 * when the body is not valid JSON. Callers validate the result once with a
 * concrete Zod schema at the boundary.
 *
 * 응답 본문을 검증되지 않은 JSON으로 읽으며, 유효한 JSON이 아니면
 * {@link SyntaxError}를 던집니다. 호출자는 경계에서 구체적인 Zod
 * 스키마로 결과를 한 번 검증함.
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
 *
 * 값을 Zod 스키마로 파싱하며, 검증 실패 시 주어진 메시지로 일반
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
 * Extracts the human-readable `error` message from a validated error body,
 * falling back to the given message.
 *
 * 검증된 에러 본문에서 사람이 읽을 수 있는 `error` 메시지를 추출하고,
 * 없으면 주어진 메시지를 대체 값으로 사용함.
 */
export function errorBodyMessage(
  body: ErrorBody | null,
  fallback: string,
): string {
  return body?.error || fallback;
}

/**
 * Extracts the machine-readable `code` field from a validated error body,
 * falling back to the given code.
 *
 * 검증된 에러 본문에서 기계 판독 가능한 `code` 필드를 추출하고,
 * 없으면 주어진 코드를 대체 값으로 사용함.
 */
export function errorBodyCode(
  body: ErrorBody | null,
  fallback: string,
): string {
  return body?.code || fallback;
}

/**
 * Extracts an optional non-negative safe-integer `expectedOffset` field from
 * a validated error body.
 *
 * 검증된 에러 본문에서 선택적 음수가 아닌 안전 정수 `expectedOffset` 필드를
 * 추출함.
 */
export function errorBodyExpectedOffset(
  body: ErrorBody | null,
): number | undefined {
  const offset = body?.expectedOffset;
  if (offset !== undefined && Number.isSafeInteger(offset) && offset >= 0) {
    return offset;
  }

  return undefined;
}
