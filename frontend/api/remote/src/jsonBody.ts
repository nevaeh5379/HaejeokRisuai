import { z } from "zod";

const errorBodySchema = z.strictObject({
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
 * Parses a server error body with the error schema, returning `null` when the
 * value is not an object matching the error body shape.
 *
 * 서버 에러 본문을 에러 스키마로 파싱하며, 에러 본문 형태의 객체가
 * 아니면 `null`을 반환함.
 */
export function parseErrorBody(body: unknown): ErrorBody | null {
  const result = errorBodySchema.safeParse(body);
  return result.success ? result.data : null;
}

/**
 * Reads a response body as unvalidated JSON, returning `null` when the body
 * cannot be read or is not valid JSON. Never throws.
 *
 * 응답 본문을 검증되지 않은 JSON으로 읽으며, 본문을 읽을 수 없거나
 * 유효한 JSON이 아니면 `null`을 반환함. 예외를 던지지 않음.
 */
export async function readJsonBody(
  response: Response,
): Promise<unknown | null> {
  try {
    const text = await response.text();
    if (!text.trim()) return null;
    return parseJsonText(text);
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
 * Extracts the human-readable `error` message from a parsed JSON error
 * body, falling back to the given message.
 *
 * 파싱된 JSON 에러 본문에서 사람이 읽을 수 있는 `error` 메시지를
 * 추출하고, 없으면 주어진 메시지를 대체 값으로 사용함.
 */
export function errorBodyMessage(body: unknown, fallback: string): string {
  const error = parseErrorBody(body)?.error;
  if (error) return error;
  return fallback;
}

/**
 * Extracts the machine-readable `code` field from a parsed JSON error
 * body, falling back to the given code.
 *
 * 파싱된 JSON 에러 본문에서 기계 판독 가능한 `code` 필드를 추출하고,
 * 없으면 주어진 코드를 대체 값으로 사용함.
 */
export function errorBodyCode(body: unknown, fallback: string): string {
  const code = parseErrorBody(body)?.code;
  if (code) return code;
  return fallback;
}

/**
 * Extracts an optional non-negative safe-integer `expectedOffset` field
 * from a parsed JSON error body.
 *
 * 파싱된 JSON 에러 본문에서 선택적 음수가 아닌 안전 정수
 * `expectedOffset` 필드를 추출함.
 */
export function errorBodyExpectedOffset(body: unknown): number | undefined {
  const offset = parseErrorBody(body)?.expectedOffset;
  if (
    offset !== undefined &&
    Number.isSafeInteger(offset) &&
    offset >= 0
  ) {
    return offset;
  }

  return undefined;
}
