/**
 * Normalizes one raw header value into a string: arrays take the first
 * entry, non-strings become empty. Auth and asset paths read headers this
 * way.
 * 원본 헤더 값을 문자열로 정규화합니다: 배열은 첫 항목을 취하고, 문자열이
 * 아닌 것은 빈 문자열이 됩니다. 인증과 자산 경로가 이렇게 헤더를 읽습니다.
 *
 * @param authHeader - Raw header value. 원본 헤더 값입니다.
 * @returns The normalized string. 정규화된 문자열입니다.
 */
export function normalizeAuthHeader(authHeader: unknown): string {
  if (typeof authHeader === "string") return authHeader;
  if (Array.isArray(authHeader) && typeof authHeader[0] === "string") {
    return authHeader[0];
  }
  return "";
}

/**
 * Checks a content-type header against application/octet-stream, ignoring
 * parameters before comparing the content type.
 * 매개변수를 무시하고 content-type 헤더를 application/octet-stream과
 * 대조합니다.
 *
 * @param contentType - Raw content-type header. 원본 content-type 헤더입니다.
 * @returns Whether the type is application/octet-stream.
 *   application/octet-stream인지 여부입니다.
 */
export function isOctetStream(contentType: unknown): boolean {
  if (typeof contentType !== "string") return false;
  return (
    contentType.split(";")[0].trim().toLowerCase() ===
    "application/octet-stream"
  );
}
/**
 * Checks whether a storage key is a hexadecimal asset path or the password
 * metadata key.
 * 저장소 키가 16진수 자산 경로 또는 비밀번호 메타데이터 키인지 검사합니다.
 *
 * @param value - Candidate storage key. 검사할 저장소 키입니다.
 * @returns Whether the key has the expected shape. 키가 기대한 형태인지
 *   여부입니다.
 */
export function isHexAssetPath(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (/^[0-9a-fA-F]+$/.test(value.toUpperCase().trim()) ||
      value === "__password")
  );
}
