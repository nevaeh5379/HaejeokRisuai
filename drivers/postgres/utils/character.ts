import { PostgresPayloadError } from "../../common/storageErrors.ts";

const MAX_SEARCH_LENGTH = 256;
const DEFAULT_SEARCH_LIMIT = 100;
const MAX_SEARCH_LIMIT = 500;

/**
 * Escapes PostgreSQL LIKE/ILIKE wildcard and escape characters (`\`, `%`, `_`).
 * Example usage:
 * const pattern = `%${escapeLikePattern(query)}%`;
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * Validates and trims a character search query string.
 * Example usage:
 * const tag = normalizeSearchQuery(rawTag, "tag");
 */
export function normalizeSearchQuery(
  raw: unknown,
  field: "tag" | "name",
): string {
  const value = typeof raw === "string" ? raw.trim() : "";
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
 * Parses and clamps a character search limit into `[1, 500]`, defaulting to `100`.
 * Example usage:
 * const limit = normalizeSearchLimit(rawLimit);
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
 * Example usage:
 * const { offset, limit } = validateListPagination(options);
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
