import { parse } from "valibot";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { jsonObjectSchema } from "../../common/valueSchema.ts";

export function normalizePagination(options: {
  offset: number;
  limit: number;
}): { offset: number; limit: number } {
  const offset = Math.floor(Number(options.offset));
  const limit = Math.floor(Number(options.limit));
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new StoragePayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new StoragePayloadError("limit must be a non-negative integer");
  }
  return { offset, limit };
}

export function parseJsonRecord(value: string): JsonObject {
  return parseJsonObject(JSON.parse(value)) ?? {};
}

export function projectFields<TValue>(
  full: JsonObject,
  keys: readonly string[],
): TValue {
  const out: JsonObject = {};
  for (const key of keys) out[key] = full[key];
  return parse(jsonObjectSchema<TValue>(), out);
}
