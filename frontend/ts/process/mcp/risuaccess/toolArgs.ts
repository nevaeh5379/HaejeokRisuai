import type { JsonObject } from "@risuai/protocol/json.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

export function parseArgsObject(args: unknown): JsonObject {
  return parseJsonObject(args) ?? {};
}

export function readStringField(
  obj: JsonObject,
  key: string,
): string | undefined {
  const value = objectProperty(obj, key);
  return typeof value === "string" ? value : undefined;
}

export function readNumberField(
  obj: JsonObject,
  key: string,
): number | undefined {
  const value = objectProperty(obj, key);
  return typeof value === "number" ? value : undefined;
}

export function readBooleanField(
  obj: JsonObject,
  key: string,
): boolean | undefined {
  const value = objectProperty(obj, key);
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
  return parseJsonObject(objectProperty(obj, key)) ?? undefined;
}

