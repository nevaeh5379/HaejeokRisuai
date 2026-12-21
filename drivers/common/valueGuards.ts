/**
 * Checks whether a runtime value is an array without narrowing the element type.
 * 요소 타입을 좁히지 않고 런타임 값이 배열인지 확인한다.
 */
export function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}
