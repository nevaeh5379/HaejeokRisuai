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

function encodeSpecialNumber(
  value: number,
): number | StorageSyncSpecialEnvelope {
  if (Number.isNaN(value)) return { [SPECIAL_TAG]: "nan" };
  if (value === Number.POSITIVE_INFINITY) return { [SPECIAL_TAG]: "infinity" };
  if (value === Number.NEGATIVE_INFINITY) return { [SPECIAL_TAG]: "-infinity" };
  if (Object.is(value, -0)) return { [SPECIAL_TAG]: "-0" };
  return value;
}

function encodeObject(value: object): object {
  const entries = Object.entries(value);
  if (entries.some(([key]) => key === SPECIAL_TAG || key === OBJECT_TAG)) {
    return {
      [OBJECT_TAG]: entries.map(([key, item]) => [
        key,
        encodeStorageSyncValue(item),
      ]),
    };
  }

  const encoded = entries.map(([, item]) => encodeStorageSyncValue(item));
  const changed = encoded.findIndex(
    (next, index) => next !== entries[index][1],
  );
  if (changed === -1) return value;

  return Object.fromEntries(
    entries.map(([key, original], index) => [
      key,
      index < changed ? original : encoded[index],
    ]),
  );
}

function specialValue(tag: StorageSyncSpecialTag): number | undefined {
  if (tag === "undefined") return undefined;
  if (tag === "nan") return Number.NaN;
  if (tag === "infinity") return Number.POSITIVE_INFINITY;
  if (tag === "-infinity") return Number.NEGATIVE_INFINITY;
  return -0;
}

function decodeTaggedObject(raw: unknown): object | null {
  if (!Array.isArray(raw)) return null;
  const keys: string[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const key: unknown = entry[0];
    if (typeof key !== "string") return null;
    keys.push(key);
  }
  return Object.fromEntries(
    raw.map((entry, index) => [
      keys[index],
      decodeStorageSyncValue(Array.isArray(entry) ? entry[1] : undefined),
    ]),
  );
}

function decodePlainObject(value: object): object {
  const entries = Object.entries(value);
  const decoded = entries.map(([, item]) => decodeStorageSyncValue(item));
  const changed = decoded.findIndex(
    (next, index) => next !== entries[index][1],
  );
  if (changed === -1) return value;

  return Object.fromEntries(
    entries.map(([key, original], index) => [
      key,
      index < changed ? original : decoded[index],
    ]),
  );
}

/**
 * Encodes a runtime value for storage sync transport, preserving special JS values.
 * 특수 JS 값을 보존하며 저장소 동기화 전송용으로 런타임 값을 인코딩한다.
 *
 * @param value - Runtime value to encode. 인코딩할 런타임 값.
 * @returns Transport-safe encoded value. 전송에 안전하게 인코딩된 값.
 */
function encodeStorageSyncValue(value: unknown): unknown {
  if (value === undefined) return { [SPECIAL_TAG]: "undefined" };
  if (typeof value === "number") return encodeSpecialNumber(value);
  if (Array.isArray(value)) {
    return Array.from(value, (item) => encodeStorageSyncValue(item));
  }
  if (!value || typeof value !== "object") return value;
  return encodeObject(value);
}

/**
 * Decodes a value from storage sync transport, restoring special JS values.
 * 저장소 동기화 전송에서 특수 JS 값을 복원하며 값을 디코딩한다.
 *
 * @param value - Encoded transport value. 인코딩된 전송 값.
 * @returns Restored runtime value. 복원된 런타임 값.
 */
function decodeStorageSyncValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return Array.from(value, (item) => decodeStorageSyncValue(item));
  }
  if (!value || typeof value !== "object") return value;

  const entries = Object.entries(value);
  if (entries.length === 1 && entries[0][0] === SPECIAL_TAG) {
    const special = specialEnvelopeSchema.safeParse(value);
    if (special.success) return specialValue(special.data[SPECIAL_TAG]);
  }
  if (entries.length === 1 && entries[0][0] === OBJECT_TAG) {
    const tagged = decodeTaggedObject(entries[0][1]);
    if (tagged !== null) return tagged;
  }
  return decodePlainObject(value);
}

export {
  OBJECT_TAG as STORAGE_SYNC_OBJECT_TAG,
  SPECIAL_TAG as STORAGE_SYNC_SPECIAL_TAG,
  decodeStorageSyncValue,
  encodeStorageSyncValue,
};
