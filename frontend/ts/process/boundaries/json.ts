import type { z } from "zod";

/**
 * Parses a JSON string and returns its array length, or `null` if invalid or not an array.
 * JSON 문자열을 파싱하여 배열 길이를 반환하고, 유효하지 않거나 배열이 아니면 `null`을 반환함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Array length, or `null`. 배열 길이 또는 `null`.
 */
export function parseJsonArrayLength(text: string): number | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.length : null;
  } catch {
    return null;
  }
}

/**
 * Parses a JSON string and validates it with a Zod schema, returning `null`
 * when the JSON structure does not match while still throwing on syntax errors.
 * JSON 문자열을 파싱해 Zod 스키마로 검증하며, 구문 오류는 그대로 던지고
 * 스키마 불일치 시에는 `null`을 반환함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated value, or `null` on schema mismatch. 검증된 값 또는 스키마 불일치 시 `null`.
 */
export function parseJsonWithOptionalSchema<T>(
  text: string,
  schema: z.ZodType<T>,
): T | null {
  const raw: unknown = JSON.parse(text);
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Checks whether a value is strictly null or undefined at a dynamic boundary.
 * 동적 경계에서 값이 null 또는 undefined인지 확인함.
 *
 * @param value - Boundary value to inspect. 검사할 경계 값.
 * @returns `true` when `null` or `undefined`. `null` 또는 `undefined`이면 `true`.
 */
export function isBoundaryNullish(value: unknown): boolean {
  return value === null || value === undefined;
}

/**
 * Parses a JSON text and returns its length when it is an array or string.
 * JSON 텍스트를 파싱하여 배열 또는 문자열일 때 길이를 반환함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Array/string length, or `0` otherwise. 배열/문자열 길이 또는 `0`.
 */
export function parseJsonCollectionLength(text: string): number {
  try {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value) || typeof value === "string") {
      return value.length;
    }
    return 0;
  } catch {
    return 0;
  }
}

/**
 * Parses a JSON string and validates it through a caller-supplied envelope parser.
 * JSON 문자열을 파싱하여 호출자가 제공한 봉투 파서로 검증함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @param headerSchema - Concrete Zod header schema to pre-check. 사전 확인용 구체 Zod 헤더 스키마.
 * @param parseEnvelope - Envelope parser invoked when the header matches. 헤더 일치 시 호출되는 봉투 파서.
 * @returns Matched header and parsed envelope, or `null` when invalid. 일치한 헤더와 파싱된 봉투 또는 유효하지 않으면 `null`.
 */
export function parseJsonHeaderAndEnvelope<THeader, TEnvelope>(
  text: string,
  headerSchema: z.ZodType<THeader>,
  parseEnvelope: (raw: unknown) => TEnvelope,
): { header: THeader; envelope: TEnvelope } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const header = headerSchema.safeParse(raw);
  if (!header.success) return null;
  return { header: header.data, envelope: parseEnvelope(raw) };
}

/**
 * Parses a JSON array or string and tests whether it includes `needle`.
 * JSON 배열 또는 문자열을 파싱하여 `needle` 포함 여부를 검사함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @param needle - Substring or array item to search for. 검색할 문자열 또는 항목.
 * @returns Inclusion result, or `null` when invalid or not an array/string. 포함 여부 또는 유효하지 않거나 배열/문자열이 아니면 `null`.
 */
export function parseJsonIncludesCollection(
  text: string,
  needle: string,
): boolean | null {
  try {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value)) return value.includes(needle);
    if (typeof value === "string") return value.includes(needle);
    return null;
  } catch {
    return null;
  }
}

/** Reads one path segment from an opaque decoded JSON value. 불투명 디코딩 JSON 값에서 경로 세그먼트 하나를 읽는다. */
function readOpaqueJsonSegment(value: unknown, segment: string): unknown {
  if (Array.isArray(value)) {
    const index = Number(segment);
    if (!Number.isInteger(index) || index < 0 || index >= value.length) {
      return undefined;
    }
    return value[index];
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === segment) return entry;
    }
  }
  return undefined;
}

/**
 * Parses a JSON text and extracts the dot-separated path value formatted as a string.
 * JSON 텍스트를 파싱해 점(`.`)으로 구분된 경로의 값을 문자열로 추출함.
 *
 * @param jsonText - Raw JSON text. 원시 JSON 텍스트.
 * @param dotPath - Dot-separated property/index path. 점으로 구분된 속성·인덱스 경로.
 * @returns Formatted value at the path, or `null` when JSON parsing fails. 경로의 포맷된 값 또는 JSON 파싱 실패 시 `null`.
 */
export function extractJsonPathFromText(
  jsonText: string,
  dotPath: string,
): string | null {
  let current: unknown;
  try {
    current = JSON.parse(jsonText);
  } catch {
    return null;
  }
  for (const segment of dotPath.split(".")) {
    if (current === undefined || current === null) return "";
    current = readOpaqueJsonSegment(current, segment);
  }
  if (current === undefined || current === null) return "";
  if (typeof current === "string") return current;
  if (typeof current === "number" || typeof current === "boolean") {
    return String(current);
  }
  return JSON.stringify(current);
}
