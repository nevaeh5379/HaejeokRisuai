import { PostgresPayloadError } from "./storageErrors.ts";

const MAX_SEARCH_LENGTH = 256;
const DEFAULT_SEARCH_LIMIT = 100;
const MAX_SEARCH_LIMIT = 500;

/**
 * Escapes LIKE/ILIKE wildcard and escape characters (`\`, `%`, `_`).
 * LIKE/ILIKE 와일드카드 및 이스케이프 문자(`\`, `%`, `_`)를 이스케이프한다.
 *
 * @param value - Raw search text. 원시 검색 문자열.
 * @returns Escaped LIKE/ILIKE pattern text. 이스케이프된 LIKE/ILIKE 패턴 문자열.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * Validates and trims a character search query string.
 * 캐릭터 검색어 문자열을 검증하고 앞뒤 공백을 제거한다.
 *
 * @param raw - Search query string. 검색어 문자열.
 * @param field - Field name used in error messages. 오류 메시지에 사용할 필드명.
 * @returns Trimmed non-empty search query. 앞뒤 공백이 제거된 비어 있지 않은 검색어.
 */
export function normalizeSearchQuery(
  raw: string,
  field: "tag" | "name",
): string {
  const value = raw.trim();
  if (!value) {
    throw new PostgresPayloadError(`${field} must be a non-empty string`);
  }
  if (value.length > MAX_SEARCH_LENGTH) {
    throw new PostgresPayloadError(
      `${field} must be at most ${MAX_SEARCH_LENGTH} characters`,
    );
  }
  return value;
}

/**
 * Clamps a character search limit into `[1, 500]`, defaulting to `100`.
 * 캐릭터 검색 제한을 `[1, 500]`으로 보정한다. 기본값은 `100`이다.
 *
 * @param rawLimit - Requested result limit. 요청된 결과 개수 제한.
 * @returns Clamped limit value. 보정된 제한 값.
 */
export function normalizeSearchLimit(rawLimit?: number): number {
  if (rawLimit === undefined) return DEFAULT_SEARCH_LIMIT;
  const parsed = Number.parseInt(String(rawLimit), 10);
  return Number.isSafeInteger(parsed)
    ? Math.min(Math.max(parsed, 1), MAX_SEARCH_LIMIT)
    : DEFAULT_SEARCH_LIMIT;
}

/**
 * Validates non-negative integer pagination bounds for character list queries.
 * 캐릭터 목록 조회의 음이 아닌 정수 페이지네이션 범위를 검증한다.
 *
 * @param options - Offset and limit pair. 오프셋과 제한 값 쌍.
 * @returns Validated offset and limit pair. 검증된 오프셋과 제한 값 쌍.
 */
export function validateListPagination(options: {
  offset: number;
  limit: number;
}): { offset: number; limit: number } {
  if (!Number.isSafeInteger(options.offset) || options.offset < 0) {
    throw new PostgresPayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(options.limit) || options.limit < 0) {
    throw new PostgresPayloadError("limit must be a non-negative integer");
  }
  return { offset: options.offset, limit: options.limit };
}
