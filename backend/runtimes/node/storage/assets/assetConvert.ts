/**
 * Converts one unknown database value into a Buffer when possible.
 * 가능한 경우 알 수 없는 데이터베이스 값 하나를 Buffer로 변환합니다.
 */
export function toRowBuffer(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string") return Buffer.from(value);
  return null;
}

/**
 * Reads one optional text column value, treating empty as missing.
 * 빈 값을 누락으로 취급하며 선택적 텍스트 컬럼 값 하나를 읽습니다.
 */
export function rowText(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Converts one database timestamp value into epoch milliseconds.
 * 하나의 데이터베이스 타임스탬프 값을 에폭 밀리초로 변환합니다.
 */
export function toEpochMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" || typeof value === "string") {
    return new Date(value).getTime();
  }
  return Date.now();
}