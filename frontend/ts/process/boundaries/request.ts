import { z } from "zod";

const streamChunkSchema = z.record(z.string(), z.string());

const BLOCKED_NESTED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Reports whether `normalizedText` is syntactically valid JSON.
 * `normalizedText`가 구문상 유효한 JSON인지 여부를 반환함.
 *
 * @param normalizedText - JSON text to validate. 검증할 JSON 텍스트.
 * @returns `true` when valid JSON, otherwise `false`. 유효한 JSON이면 `true`, 아니면 `false`.
 */
export function isValidJsonText(normalizedText: string): boolean {
  try {
    JSON.parse(normalizedText);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a JSON string and writes the decoded value into a cloned nested object path.
 * JSON 문자열을 파싱하고 복제된 중첩 객체 경로에 디코딩된 값을 기록함.
 *
 * @param obj - Source request body object. 원본 요청 본문 객체.
 * @param parts - Dot-split property path segments. 점으로 분리된 속성 경로 조각.
 * @param jsonText - Validated JSON text to decode. 디코딩할 검증된 JSON 텍스트.
 * @returns New object with the decoded JSON value written at `parts`. `parts`에 디코딩된 JSON 값이 기록된 새 객체.
 */
export function setNestedJsonTextValue<T extends object>(
  obj: T,
  parts: string[],
  jsonText: string,
): T {
  const decoded: unknown = JSON.parse(jsonText);
  return assignNestedUnknown(obj, parts, decoded);
}

/** Writes an opaque decoded value at `parts` while blocking prototype-pollution keys. 프로토타입 오염 키를 차단하며 `parts` 위치에 불투명 디코딩 값을 기록함. */
function assignNestedUnknown<T extends object>(
  obj: T,
  parts: string[],
  value: unknown,
): T {
  const [head, ...rest] = parts;
  if (!head || BLOCKED_NESTED_KEYS.has(head)) return obj;
  if (rest.length === 0) return { ...obj, [head]: value };

  let child: object = {};
  for (const [existingKey, existingValue] of Object.entries(obj)) {
    if (existingKey !== head) continue;
    const candidate: unknown = existingValue;
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      !Array.isArray(candidate)
    ) {
      child = candidate;
    }
    break;
  }
  return { ...obj, [head]: assignNestedUnknown(child, rest, value) };
}

/**
 * Validates model-generated JSON tool arguments and returns the validated JSON text.
 * 모델이 생성한 JSON 도구 인자를 검증하고 유효한 JSON 텍스트를 반환함.
 *
 * @param argumentsText - Raw JSON arguments text. 원시 JSON 인자 텍스트.
 * @returns Validated JSON arguments string. 검증된 JSON 인자 문자열.
 */
export function normalizeToolArgumentsJson(argumentsText: string): string {
  JSON.parse(argumentsText);
  return argumentsText;
}

/**
 * Wraps a Google tool response string as `{ data }` after parsing JSON when possible.
 * 가능하면 JSON으로 파싱한 뒤 Google 도구 응답 문자열을 `{ data }` 객체로 감쌈.
 *
 * @param text - Tool response text. 도구 응답 텍스트.
 * @returns Plain response object `{ data }`. 일반 응답 객체 `{ data }`.
 */
export function buildGoogleToolResponseObject(text: string): object {
  try {
    const raw: unknown = JSON.parse(text);
    return { data: raw };
  } catch {
    return { data: text };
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
 * Reads a Fetch JSON response and validates it with a concrete schema alongside its serialized raw text.
 * Fetch JSON 응답을 읽어 구체 스키마로 검증하고 직렬화된 원본 텍스트와 함께 반환함.
 *
 * @param response - Fetch response object. Fetch 응답 객체.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Parsed payload (or `null`) and raw serialized JSON text. 파싱된 페이로드(또는 `null`)와 직렬화된 원본 JSON 텍스트.
 */
export async function readResponseWithSchemaAndRaw<T>(
  response: Pick<Response, "json">,
  schema: z.ZodType<T>,
): Promise<{ parsed: T | null; rawText: string }> {
  const rawJson: unknown = await response.json();
  const parsed = schema.safeParse(rawJson);
  return {
    parsed: parsed.success ? parsed.data : null,
    rawText: JSON.stringify(rawJson),
  };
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
