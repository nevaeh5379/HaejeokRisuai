import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";

export type OptionalJsonObject = { [key: string]: JsonValue | undefined };
type JsonInputValue = string | number | boolean | object | null | undefined;

type JsonParseResult =
  | { ok: true; value: JsonValue }
  | { ok: false };

function parseJsonUnknown(value: unknown): JsonParseResult {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return { ok: true, value };
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { ok: true, value }
      : { ok: false };
  }
  if (Array.isArray(value)) return parseJsonArrayUnknown(value);
  if (value && typeof value === "object") return parseJsonObjectUnknown(value);
  return { ok: false };
}

function parseJsonArrayUnknown(value: readonly JsonInputValue[]): JsonParseResult {
  const result: JsonValue[] = [];
  for (const item of value) {
    const parsed = parseJsonUnknown(item);
    if (!parsed.ok) return { ok: false };
    result.push(parsed.value);
  }
  return { ok: true, value: result };
}

function parseJsonObjectUnknown(value: object): JsonParseResult {
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    const parsed = parseJsonUnknown(item);
    if (!parsed.ok) return { ok: false };
    result[key] = parsed.value;
  }
  return { ok: true, value: result };
}

function parseJsonRaw(text: string): JsonParseResult {
  try {
    const raw: unknown = JSON.parse(text);
    return parseJsonUnknown(raw);
  } catch {
    return { ok: false };
  }
}

export function parseJsonTextValue(text: string): JsonValue | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  return parsed.value;
}

export function parseJsonArrayText(text: string): JsonValue[] | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  return Array.isArray(parsed.value) ? parsed.value : null;
}

export function parseJsonObjectText(text: string): OptionalJsonObject | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  if (parsed.value === null || typeof parsed.value !== "object") return null;
  if (Array.isArray(parsed.value)) return null;
  return parsed.value;
}

export function parseJsonChatArrayText(
  text: string,
): OptionalJsonObject[] | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  if (!Array.isArray(parsed.value)) return null;
  const result: OptionalJsonObject[] = [];
  for (const item of parsed.value) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return null;
    }
    result.push(item);
  }
  return result;
}

export function parseJsonIncludesText(
  text: string,
  needle: string,
): boolean | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  if (Array.isArray(parsed.value)) return parsed.value.includes(needle);
  if (typeof parsed.value === "string") return parsed.value.includes(needle);
  return null;
}

export function getArrayItem<T>(
  items: readonly T[],
  index: number,
): T | undefined {
  return items[index];
}

export function getRecordItem<T>(
  record: Record<string, T>,
  key: string,
): T | undefined {
  return record[key];
}

export function getOptionalJsonItem(
  record: OptionalJsonObject,
  key: string,
): JsonValue | undefined {
  return record[key];
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function getStringItem(
  value: string,
  index: number,
): string | undefined {
  return value[index];
}

export function jsonValueToVarString(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") return value;
  return String(value);
}
