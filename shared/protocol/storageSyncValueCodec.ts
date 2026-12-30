import { z } from "zod";

const SPECIAL_TAG = "__risu_storage_sync_special_v1_4bd9821f__";
const OBJECT_TAG = "__risu_storage_sync_object_v1_4bd9821f__";

const specialTagSchema = z.enum([
  "undefined",
  "nan",
  "infinity",
  "-infinity",
  "-0",
]);
export type StorageSyncSpecialTag = z.infer<typeof specialTagSchema>;

const specialEnvelopeSchema = z.strictObject({
  [SPECIAL_TAG]: specialTagSchema,
});
export type StorageSyncSpecialEnvelope = z.infer<
  typeof specialEnvelopeSchema
>;

function entriesOf(value: object): Array<[string, unknown]> {
  return Object.entries(value);
}

function encodeSpecialNumber(
  value: number,
): number | StorageSyncSpecialEnvelope {
  if (Number.isNaN(value)) return { [SPECIAL_TAG]: "nan" };
  if (value === Number.POSITIVE_INFINITY) return { [SPECIAL_TAG]: "infinity" };
  if (value === Number.NEGATIVE_INFINITY) return { [SPECIAL_TAG]: "-infinity" };
  if (Object.is(value, -0)) return { [SPECIAL_TAG]: "-0" };
  return value;
}

function escapeObject(
  entries: ReadonlyArray<readonly [string, unknown]>,
): object {
  return {
    [OBJECT_TAG]: entries.map(([key, item]): [string, unknown] => [
      key,
      encodeStorageSyncValue(item),
    ]),
  };
}

function encodeObject(value: object): object {
  const entries = entriesOf(value);
  const mustEscape = entries.some(
    ([key]) => key === SPECIAL_TAG || key === OBJECT_TAG,
  );
  if (mustEscape) return escapeObject(entries);

  let encoded: Array<[string, unknown]> | null = null;
  for (let index = 0; index < entries.length; index++) {
    const key = entries[index][0];
    const original = entries[index][1];
    const next = encodeStorageSyncValue(original);
    if (next !== original && encoded === null) {
      encoded = [];
      for (let previous = 0; previous < index; previous++) {
        encoded.push([entries[previous][0], entries[previous][1]]);
      }
    }
    if (encoded !== null) encoded.push([key, next]);
  }
  return encoded === null ? value : Object.fromEntries(encoded);
}

function specialValue(tag: StorageSyncSpecialTag): number | undefined {
  if (tag === "undefined") return undefined;
  if (tag === "nan") return Number.NaN;
  if (tag === "infinity") return Number.POSITIVE_INFINITY;
  if (tag === "-infinity") return Number.NEGATIVE_INFINITY;
  return -0;
}

function parseTaggedEntries(
  raw: unknown,
): Array<[string, unknown]> | null {
  if (!Array.isArray(raw)) return null;
  const entries: Array<[string, unknown]> = [];
  for (let index = 0; index < raw.length; index++) {
    const entry: unknown = raw[index];
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const key: unknown = entry[0];
    if (typeof key !== "string") return null;
    entries.push([key, entry[1]]);
  }
  return entries;
}

function decodeTaggedEntries(
  taggedEntries: ReadonlyArray<readonly [string, unknown]>,
): object {
  return Object.fromEntries(
    taggedEntries.map(([key, value]): [string, unknown] => [
      key,
      decodeStorageSyncValue(value),
    ]),
  );
}

function decodeStorageSyncObject(
  value: object,
  entries: ReadonlyArray<readonly [string, unknown]>,
): object {
  let decoded: Array<[string, unknown]> | null = null;
  for (let index = 0; index < entries.length; index++) {
    const key = entries[index][0];
    const original = entries[index][1];
    const next = decodeStorageSyncValue(original);
    if (next !== original && decoded === null) {
      decoded = [];
      for (let previous = 0; previous < index; previous++) {
        decoded.push([entries[previous][0], entries[previous][1]]);
      }
    }
    if (decoded !== null) decoded.push([key, next]);
  }
  return decoded === null ? value : Object.fromEntries(decoded);
}

/**
 * Encodes a runtime value for storage sync transport, preserving special JS values.
 * 특수 JS 값을 보존하며 저장소 동기화 전송용으로 런타임 값을 인코딩한다.
 */
function encodeStorageSyncValue(value: unknown): unknown {
  if (value === undefined) return { [SPECIAL_TAG]: "undefined" };
  if (typeof value === "number") return encodeSpecialNumber(value);
  if (Array.isArray(value)) {
    return Array.from(value, (item: unknown): unknown =>
      encodeStorageSyncValue(item),
    );
  }
  if (!value || typeof value !== "object") return value;
  return encodeObject(value);
}

/**
 * Decodes a value from storage sync transport, restoring special JS values.
 * 저장소 동기화 전송에서 특수 JS 값을 복원하며 값을 디코딩한다.
 */
function decodeStorageSyncValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return Array.from(value, (item: unknown): unknown =>
      decodeStorageSyncValue(item),
    );
  }
  if (!value || typeof value !== "object") return value;

  const entries = entriesOf(value);
  if (entries.length === 1 && entries[0][0] === SPECIAL_TAG) {
    const special = specialEnvelopeSchema.safeParse(value);
    if (special.success) return specialValue(special.data[SPECIAL_TAG]);
  }
  if (entries.length === 1 && entries[0][0] === OBJECT_TAG) {
    const taggedEntries = parseTaggedEntries(entries[0][1]);
    if (taggedEntries !== null) return decodeTaggedEntries(taggedEntries);
  }
  return decodeStorageSyncObject(value, entries);
}

export {
  OBJECT_TAG as STORAGE_SYNC_OBJECT_TAG,
  SPECIAL_TAG as STORAGE_SYNC_SPECIAL_TAG,
  decodeStorageSyncValue,
  encodeStorageSyncValue,
};
