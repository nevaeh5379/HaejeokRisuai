import { z } from "zod";
import type { JsonObject } from "./json.ts";
import { objectProperty } from "./objectProperty.ts";

const SPECIAL_TAG = "__risu_storage_sync_special_v1_4bd9821f__";
const OBJECT_TAG = "__risu_storage_sync_object_v1_4bd9821f__";

interface SpecialValue {
  matched: boolean;
  value: unknown;
}

type SyncJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | SyncJsonValue[]
  | { [key: string]: SyncJsonValue };

const syncNumberSchema = z.union([
  z.number(),
  z.nan(),
  z.literal(Number.POSITIVE_INFINITY),
  z.literal(Number.NEGATIVE_INFINITY),
]);

/** Recursive schema for codec values, including special numbers and undefined sentinels. */
const syncJsonValueSchema: z.ZodType<SyncJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    syncNumberSchema,
    z.boolean(),
    z.null(),
    z.undefined(),
    z.array(syncJsonValueSchema),
    z.record(z.string(), syncJsonValueSchema),
  ]),
);

type SyncJsonObject = { [key: string]: SyncJsonValue };

function defineValue(
  target: SyncJsonObject,
  key: string,
  value: unknown,
): void {
  target[key] = syncJsonValueSchema.parse(value);
}

function encodeSpecialNumber(value: number): number | JsonObject {
  if (Number.isNaN(value)) return { [SPECIAL_TAG]: "nan" };
  if (value === Number.POSITIVE_INFINITY) return { [SPECIAL_TAG]: "infinity" };
  if (value === Number.NEGATIVE_INFINITY) return { [SPECIAL_TAG]: "-infinity" };
  if (Object.is(value, -0)) return { [SPECIAL_TAG]: "-0" };
  return value;
}

function escapeObject(entries: [string, unknown][]): SyncJsonObject {
  const result: SyncJsonObject = {};
  defineValue(
    result,
    OBJECT_TAG,
    entries.map(([key, item]) => [
      key,
      encodeStorageSyncValue(item),
    ]),
  );
  return result;
}

function encodeObject(value: object): unknown {
  const entries = Object.entries(value);
  const mustEscape = entries.some(
    ([key]) => key === SPECIAL_TAG || key === OBJECT_TAG,
  );
  if (mustEscape) return escapeObject(entries);

  let encoded: SyncJsonObject | null = null;
  for (let index = 0; index < entries.length; index++) {
    const key = entries[index][0];
    const next = encodeStorageSyncValue(entries[index][1]);
    if (next !== entries[index][1] && encoded === null) {
      encoded = {};
      for (let previous = 0; previous < index; previous++) {
        defineValue(encoded, entries[previous][0], entries[previous][1]);
      }
    }
    if (encoded !== null) defineValue(encoded, key, next);
  }
  return encoded || value;
}

function encodeStorageSyncValue(value: unknown): unknown;
function encodeStorageSyncValue(value: unknown): unknown {
  if (value === undefined) return { [SPECIAL_TAG]: "undefined" };
  if (typeof value === "number") return encodeSpecialNumber(value);
  if (Array.isArray(value)) return Array.from(value, encodeStorageSyncValue);
  if (!value || typeof value !== "object") return value;
  return encodeObject(value);
}

const SPECIAL_VALUES = new Map<string, unknown>([
  ["undefined", undefined],
  ["nan", Number.NaN],
  ["infinity", Number.POSITIVE_INFINITY],
  ["-infinity", Number.NEGATIVE_INFINITY],
  ["-0", -0],
]);

function decodeSpecial(value: unknown): SpecialValue {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1
  ) {
    return { matched: false, value };
  }
  const tag = objectProperty(value, SPECIAL_TAG);
  if (typeof tag !== "string" || !SPECIAL_VALUES.has(tag)) {
    return { matched: false, value };
  }
  return { matched: true, value: SPECIAL_VALUES.get(tag) };
}

function decodeTaggedEntries(
  taggedEntries: unknown,
  fallback: object,
): unknown {
  if (!Array.isArray(taggedEntries)) return fallback;
  const decoded: SyncJsonObject = {};
  for (const entry of taggedEntries) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string"
    ) {
      return decodeStorageSyncObject(fallback);
    }
    defineValue(decoded, entry[0], decodeStorageSyncValue(entry[1]));
  }
  return decoded;
}

function decodeStorageSyncValue(value: unknown): unknown;
function decodeStorageSyncValue(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value, decodeStorageSyncValue);
  if (!value || typeof value !== "object") return value;

  const special = decodeSpecial(value);
  if (special.matched) return special.value;
  const taggedEntries = objectProperty(value, OBJECT_TAG);
  const isTagged =
    Object.keys(value).length === 1 &&
    Object.hasOwn(value, OBJECT_TAG) &&
    Array.isArray(taggedEntries);
  return isTagged
    ? decodeTaggedEntries(taggedEntries, value)
    : decodeStorageSyncObject(value);
}

function decodeStorageSyncObject(value: object): unknown {
  let decoded: SyncJsonObject | null = null;
  const entries = Object.entries(value);
  for (let index = 0; index < entries.length; index++) {
    const key = entries[index][0];
    const next = decodeStorageSyncValue(entries[index][1]);
    if (next !== entries[index][1] && decoded === null) {
      decoded = {};
      for (let previous = 0; previous < index; previous++) {
        defineValue(decoded, entries[previous][0], entries[previous][1]);
      }
    }
    if (decoded !== null) defineValue(decoded, key, next);
  }
  return decoded || value;
}

export {
  OBJECT_TAG as STORAGE_SYNC_OBJECT_TAG,
  SPECIAL_TAG as STORAGE_SYNC_SPECIAL_TAG,
  decodeStorageSyncValue,
  encodeStorageSyncValue,
};