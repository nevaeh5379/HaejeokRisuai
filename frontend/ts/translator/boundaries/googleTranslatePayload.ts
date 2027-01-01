/** Extracts the optional segment string from one Google Translate row entry. Google Translate 행 항목 하나에서 선택적 세그먼트 문자열을 추출함. */
function readSegmentText(entry: unknown): string | null {
  if (!Array.isArray(entry) || entry.length === 0) {
    throw new TypeError("Invalid Google Translate segment entry");
  }
  const text: unknown = entry[0];
  if (text !== null && typeof text !== "string") {
    throw new TypeError("Invalid Google Translate segment text");
  }
  return typeof text === "string" && text.length > 0 ? text : null;
}

/**
 * Extracts translated text segments from a raw Google Translate guest endpoint JSON response.
 * 원시 Google Translate 게스트 엔드포인트 JSON 응답에서 번역 텍스트 세그먼트를 추출함.
 *
 * @param bodyText - Raw JSON response text. 원시 JSON 응답 텍스트.
 * @returns Plain translated string or array of segment strings. 번역 문자열 또는 세그먼트 문자열 배열.
 * @throws TypeError when the response does not match the expected Google Translate shape. 응답 형태가 일치하지 않을 때.
 */
export function parseGoogleTranslateGuestResponse(
  bodyText: string,
): string | string[] {
  const raw: unknown = JSON.parse(bodyText);
  if (typeof raw === "string") return raw;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TypeError("Invalid Google Translate response payload");
  }
  const rows: unknown = raw[0];
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new TypeError("Invalid Google Translate segment list");
  }
  const segments: string[] = [];
  for (const entry of rows) {
    const text = readSegmentText(entry);
    if (text !== null) segments.push(text);
  }
  return segments;
}
