import type { JsonObject } from "@risuai/protocol/json.ts";
import { parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import { z } from "zod";

const PLUGIN_STORAGE_ENCODING_KEY = "__risuai_plugin_storage_encoding__";
const PLUGIN_STORAGE_ENCODING = "base64-json-v1";

type EncodedPluginStorageValue = {
  [PLUGIN_STORAGE_ENCODING_KEY]: typeof PLUGIN_STORAGE_ENCODING;
  data: string;
};

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function containsUnsupportedSqlUnicode(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 0 || isLowSurrogate(code)) return true;
    if (!isHighSurrogate(code)) continue;
    const next = text.charCodeAt(index + 1);
    if (!isLowSurrogate(next)) return true;
    index++;
  }
  return false;
}

function requiresEncoding(
  value: unknown,
  visited = new WeakSet<object>(),
): boolean {
  if (typeof value === "string") return containsUnsupportedSqlUnicode(value);
  if (value === null || typeof value !== "object") return false;
  if (visited.has(value)) return false;
  visited.add(value);

  for (const [key, child] of Object.entries(value)) {
    if (
      containsUnsupportedSqlUnicode(key) ||
      requiresEncoding(child, visited)
    ) {
      return true;
    }
  }

  return false;
}

const encodedPluginStorageValueSchema = z.strictObject({
  [PLUGIN_STORAGE_ENCODING_KEY]: z.literal(PLUGIN_STORAGE_ENCODING),
  data: z.string(),
});

function parseEncodedPluginStorageValue(
  value: unknown,
): EncodedPluginStorageValue | null {
  const parsed = encodedPluginStorageValueSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function stringifyUnknownValue(value: unknown): string | undefined {
  const serialized: unknown = JSON.stringify(value);
  return typeof serialized === "string" ? serialized : undefined;
}

/**
 * PostgreSQL JSONB and some native SQL JSON implementations cannot represent
 * NUL or unpaired UTF-16 surrogates. Only affected values are wrapped so the
 * ordinary plugin-storage path keeps its current size and JSON shape.
 */
export function encodePluginStorageValue(value: unknown): unknown {
  if (!requiresEncoding(value)) return value;
  const serialized = stringifyUnknownValue(value);
  if (serialized === undefined) return value;
  return {
    [PLUGIN_STORAGE_ENCODING_KEY]: PLUGIN_STORAGE_ENCODING,
    data: Buffer.from(serialized, "utf8").toString("base64"),
  } satisfies EncodedPluginStorageValue;
}

export function decodePluginStorageValue(value: unknown): unknown {
  const encoded = parseEncodedPluginStorageValue(value);
  if (!encoded) return value;
  try {
    return JSON.parse(Buffer.from(encoded.data, "base64").toString("utf8"));
  } catch {
    // A user-owned legacy object can coincidentally resemble the envelope.
    return value;
  }
}

export function decodePluginStorageRecord(
  record: JsonObject,
): JsonObject {
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(record)) {
    result[key] = parseJsonValue(decodePluginStorageValue(value));
  }
  return result;
}
