import type { JsonObject, JsonValue } from "../../protocol/json.ts";

/** Runtime guard returning a plain (non-array) object view, or null. */
export function parsePlainObject(value: unknown): object | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

function parseJsonArrayShape(
  value: readonly JsonValue[],
): JsonValue[] | null {
  const items: JsonValue[] = [];
  for (const item of value) {
    const parsed = parseJsonShape(item);
    if (parsed === null) return null;
    items.push(parsed);
  }
  return items;
}

function parseJsonObjectRecord(record: object): JsonObject | null {
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(record)) {
    const parsed = parseJsonShape(item);
    if (parsed === null) return null;
    result[key] = parsed;
  }
  return result;
}

/**
 * Deep JSON-shape parser: returns a structurally validated JSON value, or
 * null when the input is not JSON-shaped.
 */
export function parseJsonShape(value: unknown): JsonValue | null {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (Array.isArray(value)) return parseJsonArrayShape(value);
  const record = parsePlainObject(value);
  if (!record) return null;
  return parseJsonObjectRecord(record);
}