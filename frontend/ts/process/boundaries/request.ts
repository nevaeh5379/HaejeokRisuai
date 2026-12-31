import { z } from "zod";

export type RequestJsonValue =
  | string
  | number
  | boolean
  | null
  | RequestJsonValue[]
  | { [key: string]: RequestJsonValue };

export const requestJsonValueSchema: z.ZodType<RequestJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(requestJsonValueSchema),
    z.record(z.string(), requestJsonValueSchema),
  ]),
);

const streamChunkSchema = z.record(z.string(), z.string());

/**
 * Parses a normalized JSON string into a {@link RequestJsonValue}, returning `undefined` on failure.
 * 정규화된 JSON 문자열을 {@link RequestJsonValue}로 파싱하며 실패 시 `undefined`를 반환함.
 *
 * @param normalizedText - JSON text to parse. 파싱할 JSON 텍스트.
 * @returns Parsed JSON value, or `undefined`. 파싱된 JSON 값 또는 `undefined`.
 */
export function parseRequestJsonOrUndefined(
  normalizedText: string,
): RequestJsonValue | undefined {
  try {
    const raw: unknown = JSON.parse(normalizedText);
    const parsed = requestJsonValueSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parses tool-call JSON arguments into a {@link RequestJsonValue}.
 * 도구 호출 JSON 인자를 {@link RequestJsonValue}로 파싱함.
 *
 * @param argumentsText - Raw JSON arguments text. 원시 JSON 인자 텍스트.
 * @returns Parsed JSON arguments value. 파싱된 JSON 인자 값.
 */
export function parseToolArgumentsValue(argumentsText: string): RequestJsonValue {
  const raw: unknown = JSON.parse(argumentsText);
  return requestJsonValueSchema.parse(raw);
}

/**
 * Parses a Google tool response string as JSON, falling back to the raw string.
 * Google 도구 응답 문자열을 JSON으로 파싱하며 실패 시 원시 문자열을 반환함.
 *
 * @param text - Tool response text. 도구 응답 텍스트.
 * @returns Parsed JSON value or the original string. 파싱된 JSON 값 또는 원본 문자열.
 */
export function parseGoogleToolResponseValue(text: string): RequestJsonValue {
  try {
    const raw: unknown = JSON.parse(text);
    const parsed = requestJsonValueSchema.safeParse(raw);
    return parsed.success ? parsed.data : text;
  } catch {
    return text;
  }
}

/**
 * Safely serializes a boundary response payload to a JSON string for error reporting.
 * 오류 보고를 위해 경계 응답 페이로드를 JSON 문자열로 직렬화함.
 *
 * @param value - Raw response payload. 원시 응답 페이로드.
 * @returns JSON string representation. JSON 문자열 표현.
 */
export function stringifyBoundaryResponse(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Validates an untrusted response payload against a concrete Zod schema,
 * returning the parsed value or `null` when validation fails.
 * 신뢰할 수 없는 응답 페이로드를 구체 Zod 스키마로 검증하고,
 * 실패 시 `null`을 반환함.
 *
 * @param value - Raw response payload. 원시 응답 페이로드.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Parsed value or `null`. 파싱된 값 또는 `null`.
 */
export function parseOptionalResponse<T>(
  value: unknown,
  schema: z.ZodType<T>,
): T | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Extracts the first text value from a stream response chunk.
 * 스트림 응답 청크에서 첫 번째 텍스트 값을 추출함.
 *
 * @param chunk - Raw stream chunk payload. 원시 스트림 청크 페이로드.
 * @returns First text value, or `undefined`. 첫 번째 텍스트 값 또는 `undefined`.
 */
export function readStreamChunkText(chunk: unknown): string | undefined {
  const parsed = streamChunkSchema.safeParse(chunk);
  if (!parsed.success) return undefined;
  return Object.values(parsed.data).at(0);
}

export type RequestBoundaryResponse = {
  ok: boolean;
  data: unknown;
};

/**
 * Parses an OpenAI non-streaming response payload using separate success and error schemas.
 * 성공/오류 스키마로 OpenAI 비스트리밍 응답 페이로드를 파싱함.
 *
 * @param value - Raw response data. 원시 응답 데이터.
 * @param schema - Success payload schema. 성공 페이로드 스키마.
 * @returns Parsed data or `null` alongside stringified raw payload. 파싱된 데이터 또는 `null`과 문자열화된 원본 페이로드.
 */
export function parseResponseWithRaw<T>(
  value: unknown,
  schema: z.ZodType<T>,
): { parsed: T | null; rawText: string } {
  const result = schema.safeParse(value);
  if (result.success) return { parsed: result.data, rawText: "" };
  return { parsed: null, rawText: JSON.stringify(value) };
}
