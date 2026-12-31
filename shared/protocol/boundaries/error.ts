import { z } from "zod";

const errorMessageObjectSchema = z.object({
  message: z.string(),
});

const errorCodeObjectSchema = z.object({
  code: z.union([z.string(), z.number()]),
});

const errorStatusObjectSchema = z.object({
  status: z.number(),
});

/**
 * Converts a thrown boundary value into a concrete `Error` instance.
 * 던져진 경계 값을 구체적인 `Error` 인스턴스로 변환한다.
 *
 * @param error - Thrown value from a catch block or rejection. catch 절 또는 거부에서 온 던져진 값.
 * @param fallback - Fallback message when no text can be extracted. 텍스트를 추출할 수 없을 때의 대체 메시지.
 * @returns Concrete `Error` instance. 구체적인 `Error` 인스턴스.
 */
export function toBoundaryError(
  error: unknown,
  fallback = "Unknown error",
): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string" && error.length > 0) return new Error(error);
  const parsed = errorMessageObjectSchema.safeParse(error);
  if (parsed.success && parsed.data.message.length > 0) {
    return new Error(parsed.data.message);
  }
  return new Error(fallback);
}

/**
 * Extracts a human-readable message string from a thrown boundary value.
 * 던져진 경계 값에서 사람이 읽을 수 있는 메시지 문자열을 추출한다.
 *
 * @param error - Thrown value from a catch block or rejection. catch 절 또는 거부에서 온 던져진 값.
 * @param fallback - Fallback message when empty. 비어 있을 때의 대체 메시지.
 * @returns Error message string. 오류 메시지 문자열.
 */
export function describeBoundaryError(
  error: unknown,
  fallback = "Unknown error",
): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  const parsed = errorMessageObjectSchema.safeParse(error);
  if (parsed.success && parsed.data.message.length > 0) {
    return parsed.data.message;
  }
  return fallback;
}

/**
 * Extracts a string or numeric `code` field from a thrown boundary error.
 * 던져진 경계 오류에서 문자열 또는 숫자 `code` 필드를 추출한다.
 *
 * @param error - Thrown value. 던져진 값.
 * @returns Error code as string, or `undefined`. 문자열 오류 코드 또는 `undefined`.
 */
export function readBoundaryErrorCode(error: unknown): string | undefined {
  const parsed = errorCodeObjectSchema.safeParse(error);
  if (!parsed.success) return undefined;
  return String(parsed.data.code);
}

/**
 * Extracts a numeric HTTP `status` field from a thrown boundary error.
 * 던져진 경계 오류에서 숫자 HTTP `status` 필드를 추출한다.
 *
 * @param error - Thrown value. 던져진 값.
 * @returns HTTP status number, or `undefined`. HTTP 상태 코드 숫자 또는 `undefined`.
 */
export function readBoundaryErrorStatus(error: unknown): number | undefined {
  const parsed = errorStatusObjectSchema.safeParse(error);
  return parsed.success ? parsed.data.status : undefined;
}

/**
 * Wraps a typed `Error` callback so a Promise `.catch(...)` rejection value
 * is normalized at the boundary without exposing `unknown` outside boundaries.
 * Promise `.catch(...)` 거부 값을 경계 밖으로 `unknown` 노출 없이 정규화해
 * 타입이 지정된 `Error` 콜백으로 전달하도록 감싼다.
 *
 * @param handler - Typed error callback. 타입이 지정된 오류 콜백.
 * @returns Rejection handler accepting `unknown`. `unknown`을 받는 거부 핸들러.
 */
export function onBoundaryError<T>(
  handler: (error: Error) => T,
): (error: unknown) => T {
  return (error: unknown) => handler(toBoundaryError(error));
}
