import { z } from "zod";
import { safeParseJsonWithSchema } from "@risuai/protocol/boundaries/json.ts";
export {
  parseJsonText,
  parseSchema,
  readRequiredJsonBody,
} from "../../boundaries/jsonBody.ts";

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
    const result = safeParseJsonWithSchema(text, errorBodySchema);
    return result?.success ? result.data : null;
  } catch {
    return null;
  }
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
