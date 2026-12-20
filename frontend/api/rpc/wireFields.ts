import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { parseJsonValue } from "../../../shared/protocol/jsonValue.ts";

/**
 * Narrows an unknown runtime value to a non-null, non-array object without
 * using type predicates or assertions.
 * 타입 서술어 또는 단언을 쓰지 않고 알 수 없는 런타임 값을 non-null·비배열 객체로 좁힙니다.
 *
 * @param value - Runtime value to narrow. 좁힐 런타임 값입니다.
 * @returns The object when the value is a plain object, otherwise null. 값이 일반 객체이면 객체를, 아니면 null을 반환합니다.
 */
export function asObject(value: unknown): object | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

/**
 * Reads a string field, returning undefined for any other runtime value.
 * 문자열 필드를 읽으며, 그 외의 런타임 값에 대해서는 undefined를 반환합니다.
 */
export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads a number field, returning undefined for any other runtime value.
 * 숫자 필드를 읽으며, 그 외의 런타임 값에 대해서는 undefined를 반환합니다.
 */
export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/**
 * Reads a boolean field, returning undefined for any other runtime value.
 * 불리언 필드를 읽으며, 그 외의 런타임 값에 대해서는 undefined를 반환합니다.
 */
export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/**
 * Reads a wire `[key, value]` pair array, returning undefined when the value
 * is not an array of two-element arrays.
 * 값이 이원 배열의 배열이 아니면 undefined를 반환하며 와이어 `[키, 값]` 쌍
 * 배열을 읽습니다.
 *
 * @param value - Runtime value to narrow. 좁힐 런타임 값입니다.
 * @returns Parsed entry pairs, or undefined. 파싱된 항목 쌍 또는 undefined입니다.
 */
export function asEntries(
  value: unknown,
): [unknown, unknown][] | undefined {
  const parsed = parseJsonValue(value);
  if (!Array.isArray(parsed)) return undefined;
  const entries: [unknown, unknown][] = [];
  for (const item of parsed) {
    if (!Array.isArray(item) || item.length !== 2) return undefined;
    entries.push([item[0], item[1]]);
  }
  return entries;
}

/**
 * Narrows a decoded JSON value to a plain JSON object, rejecting arrays,
 * primitives, and null.
 * 배열·원시값·null을 거부하고 디코딩된 JSON 값을 일반 JSON 객체로 좁힙니다.
 *
 * @param value - Decoded JSON value. 디코딩된 JSON 값입니다.
 * @returns The object form, or null. 객체 형태 또는 null입니다.
 */
export function asJsonObject(
  value: JsonValue | undefined,
): JsonObject | null {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
    return null;
  }
  return value;
}
