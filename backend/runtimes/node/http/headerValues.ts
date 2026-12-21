/**
 * Normalizes a raw header value into a string (arrays take the first entry,
 * non-strings become empty).
 * 원본 헤더 값을 문자열로 정규화한다 (배열은 첫 항목, 비문자열은 빈 문자열).
 *
 * @param authHeader - Raw header value. 원본 헤더 값.
 * @returns Normalized string. 정규화된 문자열.
 */
export function normalizeAuthHeader(authHeader: unknown): string {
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
export function isOctetStream(contentType: unknown): boolean {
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
export function isHexAssetPath(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (/^[0-9a-fA-F]+$/.test(value.toUpperCase().trim()) ||
      value === "__password")
  );
}
