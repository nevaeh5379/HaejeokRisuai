/**
 * Serializes an object to JSON while replacing `undefined` properties with a sentinel string.
 * `undefined` 속성을 센티넬 문자열로 치환하면서 객체를 JSON으로 직렬화한다.
 *
 * @param value - Object to serialize. 직렬화할 객체.
 * @param sentinel - Replacement string for `undefined` values. `undefined` 값을 대체할 문자열.
 * @returns Serialized JSON string. 직렬화된 JSON 문자열.
 */
export function stringifyWithUndefinedSentinel(
  value: object,
  sentinel: string,
): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item === undefined ? sentinel : item,
  );
}
