/**
 * Checks whether a runtime value is an array without narrowing the element type.
 * 요소 타입을 좁히지 않고 런타임 값이 배열인지 확인한다.
 */
export function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}

/**
 * Returns a non-array object unchanged, or `null` when the value is not an object.
 * 배열이 아닌 객체는 그대로 반환하고, 객체가 아니면 `null`을 반환한다.
 *
 * @param value - Runtime value to inspect. 검사할 런타임 값.
 * @returns The object itself, or `null`. 객체 자체 또는 `null`.
 */
export function asPlainObject(value: unknown): object | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

/**
 * Requires a non-array object and throws when the value is not one.
 * 배열이 아닌 객체를 요구하며, 그렇지 않으면 예외를 던진다.
 *
 * @param value - Runtime value to validate. 검증할 런타임 값.
 * @param label - Human-readable value label used in the error. 오류에 쓰는 사람이 읽을 수 있는 값 이름.
 * @returns The validated object. 검증된 객체.
 */
export function requirePlainObject(value: unknown, label = "value"): object {
  const plain = asPlainObject(value);
  if (!plain) {
    throw new TypeError(`${label} must be an object`);
  }
  return plain;
}

/**
 * Requires an array whose elements are all non-array objects.
 * 모든 요소가 배열이 아닌 객체인 배열을 요구한다.
 *
 * @param value - Runtime value to validate. 검증할 런타임 값.
 * @param label - Human-readable value label used in the error. 오류에 쓰는 사람이 읽을 수 있는 값 이름.
 * @returns The validated object array. 검증된 객체 배열.
 */
export function requirePlainObjectArray(
  value: unknown,
  label = "value",
): object[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array`);
  }
  const result: object[] = [];
  for (const item of value) {
    result.push(requirePlainObject(item, `${label}[]`));
  }
  return result;
}
