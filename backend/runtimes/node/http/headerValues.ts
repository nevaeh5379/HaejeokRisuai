import { z } from "zod";

/**
 * Zod schema validating a string-to-string HTTP header map.
 * 문자열-문자열 HTTP 헤더 맵을 검증하는 Zod 스키마.
 */
export const stringHeadersSchema = z.record(z.string(), z.string());

/**
 * Options controlling `copyAllowedHeaders`.
 * `copyAllowedHeaders` 동작을 제어하는 옵션.
 */
export interface CopyHeadersOptions {
  /** Whether to lowercase output header keys. 출력 헤더 키를 소문자로 변환할지 여부. */
  lowercase?: boolean;
}

/**
 * Parses a header map with `stringHeadersSchema` and copies entries not present in `blocked` (matched case-insensitively).
 * `stringHeadersSchema`로 헤더 맵을 파싱하고 `blocked` 목록에 없는 항목만 대소문자 구분 없이 복사한다.
 *
 * @param input - Header map candidate. 헤더 맵 후보.
 * @param blocked - Lowercased header names to exclude. 제외할 소문자 헤더 이름 집합.
 * @param options - Copy options. 복사 옵션.
 * @returns Filtered header map. 필터링된 헤더 맵.
 */
export function copyAllowedHeaders(
  input: Record<string, string> | undefined,
  blocked: ReadonlySet<string>,
  options: CopyHeadersOptions = {},
): Record<string, string> {
  const parsed = stringHeadersSchema.safeParse(input);
  if (!parsed.success) return {};
  const out: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(parsed.data)) {
    const lowerKey = rawKey.toLowerCase();
    if (blocked.has(lowerKey)) continue;
    out[options.lowercase ? lowerKey : rawKey] = value;
  }
  return out;
}

/**
 * Normalizes a header value into a string (arrays take the first entry,
 * missing values become empty).
 * 헤더 값을 문자열로 정규화한다 (배열은 첫 항목, 없는 값은 빈 문자열).
 *
 * @param authHeader - Header value. 헤더 값.
 * @returns Normalized string. 정규화된 문자열.
 */
export function normalizeAuthHeader(
  authHeader?: string | readonly string[] | null,
): string {
  if (typeof authHeader === "string") return authHeader;
  if (Array.isArray(authHeader) && typeof authHeader[0] === "string") {
    return authHeader[0];
  }
  return "";
}

/**
 * Checks whether a content-type header is `application/octet-stream`, ignoring parameters.
 * 매개변수를 무시하고 content-type 헤더가 `application/octet-stream`인지 확인한다.
 *
 * @param contentType - Raw content-type header. 원본 content-type 헤더.
 * @returns Whether the media type is `application/octet-stream`. `application/octet-stream` 여부.
 */
export function isOctetStream(contentType: string | null | undefined): boolean {
  if (typeof contentType !== "string") return false;
  return (
    contentType.split(";")[0].trim().toLowerCase() ===
    "application/octet-stream"
  );
}
/**
 * Checks whether a storage key is a hexadecimal asset path or `__password`.
 * 저장소 키가 16진수 자산 경로 또는 `__password`인지 확인한다.
 *
 * @param value - Candidate storage key. 검사할 저장소 키.
 * @returns Whether the key matches the expected shape. 기대 형식 일치 여부.
 */
export function isHexAssetPath(value: string | null | undefined): boolean {
  return (
    typeof value === "string" &&
    (/^[0-9a-fA-F]+$/.test(value.toUpperCase().trim()) ||
      value === "__password")
  );
}
