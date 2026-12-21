import type { JsonObject, JsonValue } from "./json.ts";

function parseJsonArray<T>(value: readonly T[]): JsonValue[] | null {
  const result: JsonValue[] = [];
  for (const item of value) {
    if (item === null) {
      result.push(null);
      continue;
    }
    const parsed = parseJsonValue(item);
    if (parsed === null) return null;
    result.push(parsed);
  }
  return result;
}

function parseJsonObjectValue(value: object): JsonObject | null {
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (item === null) {
      result[key] = null;
      continue;
    }
    const parsed = parseJsonValue(item);
    if (parsed === null) return null;
    result[key] = parsed;
  }
  return result;
}

export function parseJsonValue(value: unknown): JsonValue | null {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) return parseJsonArray(value);
  if (value && typeof value === "object") return parseJsonObjectValue(value);
  return null;
}

export function parseJsonObject(value: unknown): JsonObject | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return parseJsonObjectValue(value);
}