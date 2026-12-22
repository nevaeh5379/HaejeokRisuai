/**
 * Converts a database value into a Buffer when possible.
 * 가능한 경우 데이터베이스 값을 Buffer로 변환한다.
 */
export function toRowBuffer(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string") return Buffer.from(value);
  return null;
}

/**
 * Reads an optional text column value, treating empty strings as missing.
 * 빈 문자열을 누락으로 취급하며 선택적 텍스트 컬럼 값을 읽는다.
 */
export function rowText(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Converts a database timestamp value into epoch milliseconds.
 * 데이터베이스 타임스탬프 값을 에폭 밀리초로 변환한다.
 */
export function toEpochMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" || typeof value === "string") {
    return new Date(value).getTime();
  }
  return Date.now();
}