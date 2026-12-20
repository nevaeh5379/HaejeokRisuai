"use strict";

import type { JsonObject, JsonValue } from "./json.ts";

const SPECIAL_TAG = "__risu_storage_sync_special_v1_4bd9821f__";
const OBJECT_TAG = "__risu_storage_sync_object_v1_4bd9821f__";

interface SpecialValue {
  matched: boolean;
  value: unknown;
}

function defineValue(
  target: object,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function encodeSpecialNumber(value: number): number | JsonObject {
  if (Number.isNaN(value)) return { [SPECIAL_TAG]: "nan" };
  if (value === Number.POSITIVE_INFINITY) return { [SPECIAL_TAG]: "infinity" };
  if (value === Number.NEGATIVE_INFINITY) return { [SPECIAL_TAG]: "-infinity" };
  if (Object.is(value, -0)) return { [SPECIAL_TAG]: "-0" };
  return value;
}
function encodeStorageSyncValue(value: unknown): unknown;
function encodeStorageSyncValue(value: unknown): unknown {
  if (value === undefined) return { [SPECIAL_TAG]: "undefined" };
  if (typeof value === "number") return encodeSpecialNumber(value);
  if (Array.isArray(value)) {
    return (value as JsonValue[]).map(encodeStorageSyncValue);
  }
  if (!value || typeof value !== "object") return value;

  const objectValue = value as JsonObject;
  const entries = Object.entries(objectValue);
  const mustEscape = entries.some(
    ([key]) => key === SPECIAL_TAG || key === OBJECT_TAG,
  );
  if (mustEscape) {
    return {
      [OBJECT_TAG]: entries.map(([key, item]) => [
        key,
        encodeStorageSyncValue(item),
      ]),
    };
  }

  let encoded: JsonObject | null = null;
  for (let index = 0; index < entries.length; index++) {
    const [key, item] = entries[index];
    const next = encodeStorageSyncValue(item);
    if (next !== item && encoded === null) {
      encoded = {};
      for (let previous = 0; previous < index; previous++) {
        defineValue(encoded, entries[previous][0], entries[previous][1]);
      }
    }
    if (encoded !== null) defineValue(encoded, key, next);
  }
  return encoded || value;
}

function decodeSpecial(value: unknown): SpecialValue {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Object.prototype.hasOwnProperty.call(value, SPECIAL_TAG)
  ) {
    return { matched: false, value };
  }

  const tag = (value as JsonObject)[SPECIAL_TAG];
  switch (tag) {
    case "undefined":
      return { matched: true, value: undefined };
    case "nan":
      return { matched: true, value: Number.NaN };
    case "infinity":
      return { matched: true, value: Number.POSITIVE_INFINITY };
    case "-infinity":
      return { matched: true, value: Number.NEGATIVE_INFINITY };
    case "-0":
      return { matched: true, value: -0 };
    default:
      return { matched: false, value };
  }
}

function decodeStorageSyncValue(value: unknown): unknown;
function decodeStorageSyncValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return (value as JsonValue[]).map(decodeStorageSyncValue);
  }
  if (!value || typeof value !== "object") return value;

  const special = decodeSpecial(value);
  if (special.matched) return special.value;
  const objectValue = value as JsonObject;
  const taggedEntries = objectValue[OBJECT_TAG];
  if (
    Object.keys(objectValue).length === 1 &&
    Object.prototype.hasOwnProperty.call(objectValue, OBJECT_TAG) &&
    Array.isArray(taggedEntries)
  ) {
    const decoded: JsonObject = {};
    for (const entry of taggedEntries as JsonValue[]) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string"
      ) {
        return decodeStorageSyncObject(value);
      }

      defineValue(decoded, entry[0], decodeStorageSyncValue(entry[1]));
    }
    return decoded;
  }
  return decodeStorageSyncObject(value);
}
function decodeStorageSyncObject(value: object): unknown {
  let decoded: JsonObject | null = null;
  const entries = Object.entries(value as JsonObject);
  for (let index = 0; index < entries.length; index++) {
    const [key, item] = entries[index];
    const next = decodeStorageSyncValue(item);
    if (next !== item && decoded === null) {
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
