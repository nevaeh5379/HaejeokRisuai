import type { JsonObject, JsonValue } from "../../../protocol/json.ts";

/** Runtime guard returning a plain (non-array) object view, or null. */
export function parsePlainObject(value: unknown): object | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

const INVALID_JSON_SHAPE = Symbol("invalidJsonShape");
type JsonShape = JsonValue | typeof INVALID_JSON_SHAPE;

function parseJsonArrayShape(value: readonly JsonValue[]): JsonShape {
  const items: JsonValue[] = [];
  for (const item of value) {
    const parsed = parseJsonShapeInternal(item);
    if (parsed === INVALID_JSON_SHAPE) return INVALID_JSON_SHAPE;
    items.push(parsed);
  }
  return items;
}

function parseJsonObjectRecord(record: object): JsonShape {
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(record)) {
    if (item === undefined) continue;
    const parsed = parseJsonShapeInternal(item);
    if (parsed === INVALID_JSON_SHAPE) return INVALID_JSON_SHAPE;
    result[key] = parsed;
  }
  return result;
}

function parseJsonShapeInternal(value: unknown): JsonShape {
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
  if (!record) return INVALID_JSON_SHAPE;
  return parseJsonObjectRecord(record);
}

/**
 * Deep JSON-shape parser: returns a structurally validated JSON value, or
 * null when the input is not JSON-shaped. Nested JSON null values are valid.
 * 깊은 JSON 형태 파서로 구조적으로 검증된 JSON 값을 반환합니다.
 * 입력이 JSON 형태가 아니면 null을 반환하며, 중첩된 JSON null 값은 유효합니다.
 */
export function parseJsonShape(value: unknown): JsonValue | null {
  const parsed = parseJsonShapeInternal(value);
  return parsed === INVALID_JSON_SHAPE ? null : parsed;
}