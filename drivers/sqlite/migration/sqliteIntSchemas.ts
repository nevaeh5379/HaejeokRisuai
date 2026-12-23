import { z } from "zod";

/**
 * Parses a finite number from a nullable SQLite `INTEGER` cell that may hold
 * numeric text.
 * 숫자 문자열이 들어 있을 수 있는 nullable SQLite `INTEGER` 셀에서 유한 숫자를 파싱한다.
 *
 * @param value - Raw number, string, or `null`. 원시 숫자, 문자열 또는 `null`.
 * @param allowDateFallback - Whether to fall back to `Date.parse`. `Date.parse` 폴백 허용 여부.
 * @returns Parsed finite number or `null`. 파싱된 유한 숫자 또는 `null`.
 */
function parseSqliteIntCell(
  value: number | string | null,
  allowDateFallback: boolean,
): number | null {
  if (value === null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (Number.isFinite(parsed)) return parsed;
  if (!allowDateFallback) return null;
  const parsedDate = Date.parse(trimmed);
  return Number.isFinite(parsedDate) ? parsedDate : null;
}

/**
 * Validates a nullable legacy SQLite `INTEGER` column that may hold numeric text.
 * 숫자 문자열이 들어 있을 수 있는 레거시 SQLite nullable `INTEGER` 컬럼을 검증한다.
 */
export const sqliteNullableIntSchema = z
  .union([z.number(), z.string()])
  .nullable()
  .transform((value): number | null => parseSqliteIntCell(value, false));

/**
 * Validates a nullable legacy SQLite timestamp `INTEGER` column that may hold
 * numeric strings or ISO date strings.
 * 숫자 문자열이나 ISO 날짜 문자열이 들어 있을 수 있는 레거시 SQLite nullable
 * 타임스탬프 `INTEGER` 컬럼을 검증한다.
 */
export const sqliteNullableTimestampSchema = z
  .union([z.number(), z.string()])
  .nullable()
  .transform((value): number | null => parseSqliteIntCell(value, true));
