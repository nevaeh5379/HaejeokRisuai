import type { JsonObject, JsonValue } from "./json.ts";

function parseJsonArray<T>(value: readonly T[]): JsonValue[] | null {
  const len = value.length;
  const result = new Array<JsonValue>(len);
  for (let i = 0; i < len; i++) {
    const item: unknown = value[i];
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "boolean"
    ) {
      result[i] = item;
      continue;
    }
    if (typeof item === "number") {
      if (!Number.isFinite(item)) return null;
      result[i] = item;
      continue;
    }
    const parsed = parseJsonValue(item);
    if (parsed === null) return null;
    result[i] = parsed;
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