import type { z } from "zod";

/**
 * Parses a JSON string at a system boundary and validates it with a Zod schema.
 * 시스템 경계에서 JSON 문자열을 파싱하고 Zod 스키마로 검증한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @param schema - Concrete Zod schema for the expected payload. 기대 페이로드의 구체 Zod 스키마.
 * @returns Validated domain value. 검증된 도메인 값.
 */
export function parseJsonWithSchema<T>(
  text: string,
  schema: z.ZodType<T>,
): T {
  const raw: unknown = JSON.parse(text);
  return schema.parse(raw);
}

/**
 * Safely parses a JSON string at a system boundary and validates it with a Zod schema.
 * 시스템 경계에서 JSON 문자열을 안전하게 파싱하고 Zod 스키마로 검증한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @param schema - Concrete Zod schema for the expected payload. 기대 페이로드의 구체 Zod 스키마.
 * @returns Zod safeParse result, or `null` when JSON syntax is invalid. Zod safeParse 결과, JSON 구문 오류 시 `null`.
 */
export function safeParseJsonWithSchema<T>(
  text: string,
  schema: z.ZodType<T>,
): z.ZodSafeParseResult<T> | null {
  try {
    const raw: unknown = JSON.parse(text);
    return schema.safeParse(raw);
  } catch {
    return null;
  }
}

/**
 * Validates an untrusted boundary value against a Zod schema.
 * 신뢰할 수 없는 경계 값을 Zod 스키마로 검증한다.
 *
 * @param value - Untrusted boundary value. 신뢰할 수 없는 경계 값.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated domain value. 검증된 도메인 값.
 */
export function parseBoundaryValue<T>(
  value: unknown,
  schema: z.ZodType<T>,
): T {
  return schema.parse(value);
}

/**
 * Safely validates an untrusted boundary value against a Zod schema.
 * 신뢰할 수 없는 경계 값을 Zod 스키마로 안전하게 검증한다.
 *
 * @param value - Untrusted boundary value. 신뢰할 수 없는 경계 값.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Zod safeParse result. Zod safeParse 결과.
 */
export function safeParseBoundaryValue<T>(
  value: unknown,
  schema: z.ZodType<T>,
): z.ZodSafeParseResult<T> {
  return schema.safeParse(value);
}

/**
 * Reads and validates a Fetch `Response` JSON body against a concrete Zod schema.
 * Fetch `Response`의 JSON 본문을 읽어 구체 Zod 스키마로 검증한다.
 *
 * @param response - Fetch response object. Fetch 응답 객체.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated domain value. 검증된 도메인 값.
 */
export async function readJsonResponseWithSchema<T>(
  response: Pick<Response, "json">,
  schema: z.ZodType<T>,
): Promise<T> {
  const raw: unknown = await response.json();
  return schema.parse(raw);
}

/**
 * Reads and safely validates a Fetch `Response` JSON body against a concrete Zod schema.
 * Fetch `Response`의 JSON 본문을 읽어 구체 Zod 스키마로 안전하게 검증한다.
 *
 * @param response - Fetch response object. Fetch 응답 객체.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Zod safeParse result, or `null` if body decoding throws. Zod safeParse 결과, 본문 디코딩 실패 시 `null`.
 */
export async function safeReadJsonResponseWithSchema<T>(
  response: Pick<Response, "json">,
  schema: z.ZodType<T>,
): Promise<z.ZodSafeParseResult<T> | null> {
  try {
    const raw: unknown = await response.json();
    return schema.safeParse(raw);
  } catch {
    return null;
  }
}
