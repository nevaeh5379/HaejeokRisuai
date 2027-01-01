// Cast-free scalar helpers shared by the relational codec family.
// 관계 코덱 계열이 공유하는 캐스트 없는 스칼라 헬퍼.

/** Scalar values accepted from relational runtime rows and legacy documents. 관계형 런타임 행과 레거시 문서에서 허용하는 스칼라 값. */
export type ScalarInput = string | number | boolean | null | undefined;

const NUL_JSON_PATTERN = /(?:^|[^\\])(?:\\\\)*\\u0000/;

/**
 * Deep-checks an object or string for NUL code points in values and keys.
 * 객체 또는 문자열의 값과 키에 NUL 코드 포인트가 있는지 깊게 검사한다.
 *
 * @param value - Object or string to inspect. 검사할 객체 또는 문자열.
 * @returns `true` when a NUL character is present. NUL 문자가 있으면 `true`.
 */
export function containsNul(value: object | string): boolean {
  if (typeof value === "string") return value.includes("\0");
  const serialized = JSON.stringify(value);
  return NUL_JSON_PATTERN.test(serialized);
}

/**
 * Sorts relation rows by their `position` column like the legacy codec.
 * 레거시 코덱처럼 관계 행을 `position` 컬럼 기준으로 정렬한다.
 *
 * @param value - Row carrying an optional position. 선택적 위치를 가진 행.
 * @returns Normalized numeric position. 정규화된 숫자 위치.
 */
export function positionOf(value: {
  position?: number | string | null;
}): number {
  const pos = value.position;
  if (typeof pos === "number" && Number.isFinite(pos)) return pos;
  if (typeof pos === "string" && pos.trim().length > 0) {
    const parsed = Number(pos);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Validates that a scalar value is a string, rejecting NUL text.
 * 스칼라 값이 문자열인지 검증하며 NUL 텍스트를 거부한다.
 *
 * @param value - Scalar value to validate. 검증할 스칼라 값.
 * @returns The string value. 문자열 값.
 */
export function scalarText(value: ScalarInput): string {
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error("includes \\0.");
    return value;
  }
  throw new Error("Expected text value");
}

/**
 * Coerces a scalar value into a finite number, or `null` when absent or non-numeric.
 * Rejects strings containing NUL characters.
 * 스칼라 값을 유한 숫자로 변환하며, 값이 없거나 숫자가 아니면 `null`을 반환한다.
 * NUL 문자가 포함된 문자열은 거부한다.
 */
function parseOptionalNumber(value: ScalarInput): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error("includes \\0.");
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const BOOLEAN_TEXT_VALUES = new Map<string, boolean>([
  ["true", true],
  ["1", true],
  ["false", false],
  ["0", false],
]);

/**
 * Coerces a scalar value into a boolean, or `null` when absent or unrecognized.
 * Rejects strings containing NUL characters.
 * 스칼라 값을 불리언으로 변환하며, 값이 없거나 인식할 수 없으면 `null`을 반환한다.
 * NUL 문자가 포함된 문자열은 거부한다.
 */
function parseOptionalBoolean(value: ScalarInput): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error("includes \\0.");
    return BOOLEAN_TEXT_VALUES.get(value.trim().toLowerCase()) ?? null;
  }
  return null;
}

/** Nullable numeric column from a scalar value. 스칼라 값에서 널 가능 숫자 컬럼을 읽는다. */
export function nullableNumber(value: ScalarInput): number | null {
  return parseOptionalNumber(value);
}

/** Nullable boolean column from a scalar value. 스칼라 값에서 널 가능 불리언 컬럼을 읽는다. */
export function nullableBoolean(value: ScalarInput): boolean | null {
  return parseOptionalBoolean(value);
}

/** Non-null text column with an empty-string default. 빈 문자열 기본값을 가진 비널 텍스트 컬럼. */
export function coreText(value: ScalarInput): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error("includes \\0.");
    return value;
  }
  throw new Error("Expected text column");
}

/** Non-null numeric column with a numeric default. 숫자 기본값을 가진 비널 숫자 컬럼. */
export function coreNumber(value: ScalarInput, fallback: number): number {
  return parseOptionalNumber(value) ?? fallback;
}

/** Non-null boolean column with a boolean default. 불리언 기본값을 가진 비널 불리언 컬럼. */
export function coreBoolean(value: ScalarInput, fallback: boolean): boolean {
  return parseOptionalBoolean(value) ?? fallback;
}

/** Normalizes an optional value into `null` when absent. 선택 값을 없으면 `null`로 정규화한다. */
export function orNull<T>(value: T | undefined): T | null {
  return value ?? null;
}

/** Normalizes an optional text value into an empty string when absent. 선택 텍스트 값을 없으면 빈 문자열로 정규화한다. */
export function textOrEmpty(value: string | undefined): string {
  return value ?? "";
}

/** Normalizes an optional readonly list into an empty list when absent. 선택 읽기 전용 목록을 없으면 빈 목록으로 정규화한다. */
export function listOrEmpty<T>(value: readonly T[] | undefined): readonly T[] {
  return value ?? [];
}
