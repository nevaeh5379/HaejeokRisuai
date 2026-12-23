import { z } from "zod";

const sqliteCellScalarSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.undefined(),
]);

type SqliteCellScalar = z.infer<typeof sqliteCellScalarSchema>;

/**
 * Parses a finite number from a legacy SQLite scalar cell, returning `null`
 * when absent or non-numeric.
 * 레거시 SQLite 스칼라 셀에서 유한 숫자를 파싱하며, 값이 없거나 숫자가 아니면
 * `null`을 반환한다.
 *
 * @param value - Raw SQLite cell value. 원시 SQLite 셀 값.
 * @param allowDateFallback - Whether to fall back to `Date.parse` for strings. 문자열에 `Date.parse` 폴백을 허용할지 여부.
 * @returns Parsed finite number or `null`. 파싱된 유한 숫자 또는 `null`.
 */
function parseLegacyNumberCell(
  value: SqliteCellScalar,
  allowDateFallback: boolean,
): number | null {
  if (value === null || value === undefined || typeof value === "boolean") {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) return numeric;
  if (!allowDateFallback) return null;
  const parsedDate = Date.parse(trimmed);
  return Number.isFinite(parsedDate) ? parsedDate : null;
}

/**
 * Parses a boolean from a legacy SQLite scalar cell, returning `null` when
 * absent or unrecognized.
 * 레거시 SQLite 스칼라 셀에서 불리언 값을 파싱하며, 값이 없거나 인식할 수 없으면
 * `null`을 반환한다.
 *
 * @param value - Raw SQLite cell value. 원시 SQLite 셀 값.
 * @returns Parsed boolean or `null`. 파싱된 불리언 또는 `null`.
 */
function parseLegacyBooleanCell(value: SqliteCellScalar): boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return null;
}

/**
 * Coerces a legacy SQLite nullable text column into a string or `null`.
 * 레거시 SQLite nullable 텍스트 컬럼을 문자열 또는 `null`로 변환한다.
 */
export const legacyNullableStringSchema = sqliteCellScalarSchema.transform(
  (value): string | null =>
    value === null || value === undefined ? null : String(value),
);

/**
 * Coerces a legacy SQLite text column into a string, defaulting `null` to `""`.
 * 레거시 SQLite 텍스트 컬럼을 문자열로 변환하며 `null`은 `""`로 기본 처리한다.
 */
export const legacyStringSchema = legacyNullableStringSchema.transform(
  (value): string => value ?? "",
);

/**
 * Coerces a legacy SQLite nullable numeric column into a finite number or `null`.
 * 레거시 SQLite nullable 숫자 컬럼을 유한 숫자 또는 `null`로 변환한다.
 */
export const legacyNullableNumberSchema = sqliteCellScalarSchema.transform(
  (value): number | null => parseLegacyNumberCell(value, false),
);

/**
 * Coerces a legacy SQLite numeric column into a finite number, defaulting to `0`.
 * 레거시 SQLite 숫자 컬럼을 유한 숫자로 변환하며 기본값은 `0`이다.
 */
export const legacyNumberSchema = legacyNullableNumberSchema.transform(
  (value): number => value ?? 0,
);

/**
 * Coerces a legacy SQLite nullable timestamp column (number, numeric string,
 * or date string) into a finite epoch number or `null`.
 * 레거시 SQLite nullable 타임스탬프 컬럼(숫자, 숫자 문자열, 날짜 문자열)을
 * 유한 타임스탬프 숫자 또는 `null`로 변환한다.
 */
export const legacyNullableTimestampSchema = sqliteCellScalarSchema.transform(
  (value): number | null => parseLegacyNumberCell(value, true),
);

/**
 * Coerces a legacy SQLite nullable boolean column into a boolean or `null`.
 * 레거시 SQLite nullable 불리언 컬럼을 불리언 또는 `null`로 변환한다.
 */
export const legacyNullableBooleanSchema = sqliteCellScalarSchema.transform(
  (value): boolean | null => parseLegacyBooleanCell(value),
);

/**
 * Coerces a legacy SQLite boolean column into a boolean, defaulting to `false`.
 * 레거시 SQLite 불리언 컬럼을 불리언으로 변환하며 기본값은 `false`이다.
 */
export const legacyBooleanSchema = legacyNullableBooleanSchema.transform(
  (value): boolean => value ?? false,
);
