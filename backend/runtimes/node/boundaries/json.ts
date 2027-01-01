import type { z } from "zod";

/**
 * Decodes a base64url-encoded JSON JWT segment and validates it against a schema.
 * base64url로 인코딩된 JSON JWT 세그먼트를 디코딩해 스키마로 검증한다.
 *
 * @param text - Base64url-encoded JSON segment. base64url 인코딩 JSON 세그먼트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Zod safeParse result or `null` on decode/parse failure. Zod safeParse 결과 또는 실패 시 `null`.
 */
export function decodeBase64UrlJsonSegment<T>(
  text: string,
  schema: z.ZodType<T>,
): z.ZodSafeParseResult<T> | null {
  try {
    const decoded = Buffer.from(text, "base64url").toString("utf-8");
    const raw: unknown = JSON.parse(decoded);
    return schema.safeParse(raw);
  } catch {
    return null;
  }
}

/**
 * Decodes a legacy branch state value if encoded as a JSON string.
 * 문자열 JSON으로 인코딩된 레거시 브랜치 상태를 디코딩한다.
 *
 * @param value - Stored branch state value. 저장된 브랜치 상태 값.
 * @returns Parsed JSON value or the original value. 파싱된 JSON 값 또는 원래 값.
 */
export function decodeLegacyBranchState(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed;
  } catch {
    return value;
  }
}

/**
 * Checks whether a value is an array when validating untrusted legacy JSON blobs.
 * 신뢰할 수 없는 레거시 JSON 블롭을 검증할 때 값이 배열인지 확인한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @param schema - Concrete Zod array schema. 구체 Zod 배열 스키마.
 * @returns Discriminated parse outcome. 판별된 파싱 결과.
 */
export function parseLegacyJsonArray<T>(
  text: string,
  schema: z.ZodType<T>,
):
  | { ok: true; data: T }
  | { ok: false; reason: "invalid_json" | "not_array" | "invalid_records" } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, reason: "not_array" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_records" };
  }
  return { ok: true, data: parsed.data };
}

/**
 * Computes the UTF-8 byte length of a JSON-serializable boundary payload.
 * JSON 직렬화 가능한 경계 페이로드의 UTF-8 바이트 길이를 계산한다.
 *
 * @param value - Raw boundary payload. 원시 경계 페이로드.
 * @returns Serialized byte length. 직렬화된 바이트 길이.
 */
export function measureJsonPayloadBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}
