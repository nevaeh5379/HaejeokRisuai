import type { JsonObject } from "../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
export { projectFields } from "../../common/fieldProjection.ts";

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
