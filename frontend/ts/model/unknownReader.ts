import { z } from "zod";
import {
  parseJsonValue,
} from "../../../shared/protocol/jsonValue.ts";
import type { JsonValue } from "../../../shared/protocol/json.ts";

export type { JsonValue };

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const ARRAY_INDEX_PATTERN = /^(0|[1-9]\d*)$/;

/**
 * Reads a named property from an unknown runtime value and parses it into a
 * plain JSON value, ignoring prototype-polluting keys.
 * 프로토타입 오염 키를 무시하고 알 수 없는 런타임 값에서 이름이
 * 지정된 속성을 읽어 순수 JSON 값으로 구문 분석함.
 *
 * @param value - Runtime value to inspect. 검사할 런타임 값.
 * @param key - Property name to read. 읽을 속성 이름.
 * @returns Parsed property, or `null` when unavailable. 구문 분석된 속성, 없으면 `null`.
 */
export function readJsonProperty(
  value: unknown,
  key: string,
): JsonValue | null {
  if (BLOCKED_KEYS.has(key)) return null;
  if (typeof value !== "object" || value === null) return null;
  if (Array.isArray(value)) {
    if (key === "length") return value.length;
    if (!ARRAY_INDEX_PATTERN.test(key)) return null;
    const item: unknown = value[Number(key)];
    return parseJsonValue(item);
  }
  const parsed = z.object({ [key]: z.unknown() }).safeParse(value);
  return parsed.success ? parseJsonValue(parsed.data[key]) : null;
}

/**
 * Reads an array from an unknown runtime value as plain JSON values.
 * 알 수 없는 런타임 값에서 배열을 순수 JSON 값으로 읽음.
 *
 * @param value - Runtime value to inspect. 검사할 런타임 값.
 * @returns Parsed array, or `null` when it is not an array. 파싱된 배열, 배열이 아니면 `null`.
 */
export function readJsonArray(value: unknown): readonly JsonValue[] | null {
  const parsed = parseJsonValue(value);
  if (parsed === null || !Array.isArray(parsed)) return null;
  return parsed;
}

/**
 * Reads a string from a parsed JSON value.
 * 구문 분석된 JSON 값에서 문자열을 읽음.
 *
 * @param value - Parsed JSON value. 구문 분석된 JSON 값.
 * @returns String value, or `undefined` when the value is not a string. 문자열, 문자열이 아니면 `undefined`.
 */
export function readJsonString(value: JsonValue | null): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads a finite number from a parsed JSON value.
 * 구문 분석된 JSON 값에서 유한수를 읽음.
 *
 * @param value - Parsed JSON value. 구문 분석된 JSON 값.
 * @returns Finite number, or `undefined` otherwise. 유한수, 그 외에는 `undefined`.
 */
export function readJsonNumber(value: JsonValue | null): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Reads a boolean from a parsed JSON value.
 * 구문 분석된 JSON 값에서 불리언을 읽음.
 *
 * @param value - Parsed JSON value. 구문 분석된 JSON 값.
 * @returns Boolean value, or `undefined` when the value is not a boolean. 불리언, 불리언이 아니면 `undefined`.
 */
export function readJsonBoolean(value: JsonValue | null): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}