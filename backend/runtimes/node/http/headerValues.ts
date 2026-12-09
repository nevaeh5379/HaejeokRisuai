/**
 * Normalizes one raw header value into a string: arrays take the first
 * entry, non-strings become empty. The express routes read headers this
 * way across auth and asset paths.
 * 원본 헤더 값을 문자열로 정규화합니다: 배열은 첫 항목을 취하고, 문자열이
 * 아닌 것은 빈 문자열이 됩니다. express 라우트들은 인증과 자산 경로에서
 * 이렇게 헤더를 읽습니다.
 *
 * @param authHeader - Raw header value. 원본 헤더 값입니다.
 * @returns The normalized string. 정규화된 문자열입니다.
 */
export function normalizeAuthHeader(authHeader: unknown): string {
  if (Array.isArray(authHeader)) return authHeader[0] || "";
  return typeof authHeader === "string" ? authHeader : "";
}

/**
 * Checks a content-type header against application/octet-stream, ignoring
 * parameters, like express's req.is() did for the upload routes.
 * 업로드 라우트들에 대해 express의 req.is()가 하던 것과 같이, 매개변수를
 * 무시하고 content-type 헤더를 application/octet-stream과 대조합니다.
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