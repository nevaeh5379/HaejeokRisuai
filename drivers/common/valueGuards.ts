/**
 * Checks whether a runtime value is an array without narrowing the caller's
 * declared element type.
 * 호출자가 선언한 요소 타입을 좁히지 않고 런타임 값이 배열인지 확인합니다.
 *
 * @param value - Runtime value to inspect. 확인할 런타임 값입니다.
 * @returns True when the value is an array. 값이 배열이면 true입니다.
 */
export function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}
