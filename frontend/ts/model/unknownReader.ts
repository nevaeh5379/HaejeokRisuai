import {
  parseJsonValue,
} from "../../../shared/protocol/jsonValue.ts";
import type { JsonValue } from "../../../shared/protocol/json.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";

export type { JsonValue };

/**
 * Reads a named property from an unknown runtime value and parses it into a
 * plain JSON value, without type assertions or prototype-polluting keys.
 * 타입 단언과 프로토타입 오염 키 없이 알 수 없는 런타임 값에서 이름이
 * 지정된 속성을 읽어 순수 JSON 값으로 구문 분석합니다.
 *
 * @param value - Runtime value to inspect. 검사할 런타임 값입니다.
 * @param key - Property name to read. 읽을 속성 이름입니다.
 * @returns The parsed property, or `null` when unavailable.
 * 구문 분석된 속성이며, 사용할 수 없으면 `null`입니다.
 */
export function readJsonProperty(
  value: unknown,
  key: string,
): JsonValue | null {
  if (typeof value !== "object" || value === null) return null;
  return parseJsonValue(objectProperty(value, key));
}

/**
 * Reads an array from an unknown runtime value as plain JSON values.
 * 알 수 없는 런타임 값에서 배열을 순수 JSON 값으로 읽습니다.
 *
 * @param value - Runtime value to inspect. 검사할 런타임 값입니다.
 * @returns The parsed array, or `null` when it is not an array.
 * 배열이 아니면 `null`입니다.
 */
export function readJsonArray(value: unknown): readonly JsonValue[] | null {
  const parsed = parseJsonValue(value);
  if (parsed === null || !Array.isArray(parsed)) return null;
  return parsed;
}

/**
 * Reads a string from a parsed JSON value.
 * 구문 분석된 JSON 값에서 문자열을 읽습니다.
 *
 * @param value - Parsed JSON value. 구문 분석된 JSON 값입니다.
 * @returns The string, or `undefined` when the value is not a string.
 * 값이 문자열이 아니면 `undefined`입니다.
 */
export function readJsonString(value: JsonValue | null): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads a finite number from a parsed JSON value.
 * 구문 분석된 JSON 값에서 유한수를 읽습니다.
 *
 * @param value - Parsed JSON value. 구문 분석된 JSON 값입니다.
 * @returns The finite number, or `undefined` otherwise.
 * 그 외의 경우 `undefined`입니다.
 */
export function readJsonNumber(value: JsonValue | null): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Reads a boolean from a parsed JSON value.
 * 구문 분석된 JSON 값에서 불리언을 읽습니다.
 *
 * @param value - Parsed JSON value. 구문 분석된 JSON 값입니다.
 * @returns The boolean, or `undefined` when the value is not a boolean.
 * 값이 불리언이 아니면 `undefined`입니다.
 */
export function readJsonBoolean(value: JsonValue | null): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}