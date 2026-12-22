import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Reads an own enumerable property value from a JSON object while blocking prototype-related keys.
 * 프로토타입 관련 키를 차단하면서 JSON 객체의 고유 열거 가능 속성 값을 읽는다.
 */
function readOwnField(obj: JsonObject, key: string): JsonValue | undefined {
  if (BLOCKED_KEYS.has(key)) return undefined;
  for (const [entryKey, value] of Object.entries(obj)) {
    if (entryKey === key) return value;
  }
  return undefined;
}

export function parseArgsObject(args: unknown): JsonObject {
  return parseJsonObject(args) ?? {};
}

export function readStringField(
  obj: JsonObject,
  key: string,
): string | undefined {
  const value = readOwnField(obj, key);
  return typeof value === "string" ? value : undefined;
}

export function readNumberField(
  obj: JsonObject,
  key: string,
): number | undefined {
  const value = readOwnField(obj, key);
  return typeof value === "number" ? value : undefined;
}

export function readBooleanField(
  obj: JsonObject,
  key: string,
): boolean | undefined {
  const value = readOwnField(obj, key);
  return typeof value === "boolean" ? value : undefined;
}

export function readStringArrayField(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string") result.push(item);
  }
  return result;
}

export function readObjectField(
  obj: JsonObject,
  key: string,
): JsonObject | undefined {
  return parseJsonObject(readOwnField(obj, key)) ?? undefined;
}

