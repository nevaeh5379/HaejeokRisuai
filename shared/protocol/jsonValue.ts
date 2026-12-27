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

/**
 * @deprecated Parse external input once with a Zod schema at the boundary; values decoded inside the app already have their types.
 * 외부 입력은 경계에서 Zod 스키마로 한 번 파싱하세요. 앱 내부에서 디코딩된 값은 이미 타입이 있으므로 다시 파싱하지 마세요.
 */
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

/**
 * @deprecated Parse external input once with a Zod schema at the boundary; values decoded inside the app already have their types.
 * 외부 입력은 경계에서 Zod 스키마로 한 번 파싱하세요. 앱 내부에서 디코딩된 값은 이미 타입이 있으므로 다시 파싱하지 마세요.
 */
export function parseJsonObject(value: unknown): JsonObject | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return parseJsonObjectValue(value);
}