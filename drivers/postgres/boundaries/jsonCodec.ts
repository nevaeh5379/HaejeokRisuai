import { z } from "zod";

// Persisted tag values must remain compatible with previously stored data.
const TEXT_TAG = "__risu_pg_text_utf16le_v1_8e81b0b9__";
const OBJECT_ENTRIES_TAG = "__risu_pg_object_entries_v1_8e81b0b9__";

const textWrapperSchema = z.strictObject({
  [TEXT_TAG]: z.string(),
});
const encodedKeySchema = z.union([z.string(), textWrapperSchema]);

type TextWrapper = { [TEXT_TAG]: string };

function mapJsonArrayCopyOnWrite<T>(values: T[], mapper: (val: T) => T): T[] {
  let mapped: T[] | null = null;
  for (let index = 0; index < values.length; index++) {
    const original = values[index];
    const next = mapper(original);
    if (next !== original && mapped === null) mapped = values.slice(0, index);
    if (mapped !== null) mapped.push(next);
  }
  return mapped || values;
}

/** True when a key would collide with a storage wrapper tag. */
function isReservedJsonKey(key: string): boolean {
  return key.includes("\0") || key === TEXT_TAG || key === OBJECT_ENTRIES_TAG;
}

function encodeJsonKey(value: string): string | TextWrapper {
  if (!value.includes("\0")) return value;
  return { [TEXT_TAG]: Buffer.from(value, "utf16le").toString("base64") };
}

function encodeJsonObjectValue(value: object): object {
  const entries = Object.entries(value);
  if (entries.some(([key]) => isReservedJsonKey(key))) {
    return {
      [OBJECT_ENTRIES_TAG]: entries.map(([key, entry]) => [
        encodeJsonKey(key),
        encodeJsonValue(entry),
      ]),
    };
  }

  const encoded = entries.map(([, entry]) => encodeJsonValue(entry));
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

/**
 * Encodes NUL-containing strings and reserved wrapper keys for PostgreSQL JSON storage.
 * PostgreSQL JSON 저장소를 위해 NUL 포함 문자열과 예약 래퍼 키를 인코딩한다.
 *
 * @param value - Value to encode. 인코딩할 값.
 * @returns Encoded value retaining unrelated shapes. 비대상 형태를 유지한 인코딩 결과.
 */
export function encodeJsonValue(value?: unknown): unknown {
  if (typeof value === "string") return encodeJsonKey(value);
  if (Array.isArray(value)) {
    return mapJsonArrayCopyOnWrite(value, encodeJsonValue);
  }
  if (!value || typeof value !== "object") return value;
  return encodeJsonObjectValue(value);
}

function decodeTextWrapper(value: object): string | null {
  const parsed = textWrapperSchema.safeParse(value);
  if (!parsed.success) return null;
  const encoded = parsed.data[TEXT_TAG];
  const buffer = Buffer.from(encoded, "base64");
  if (buffer.length % 2 !== 0 || buffer.toString("base64") !== encoded) {
    return null;
  }
  const decoded = buffer.toString("utf16le");
  return decoded.includes("\0") ? decoded : null;
}

function decodeEntryPair(rawPair: unknown) {
  if (!Array.isArray(rawPair) || rawPair.length !== 2) return null;
  const parsedKey = encodedKeySchema.safeParse(rawPair[0]);
  if (!parsedKey.success) return null;
  const key = decodeJsonValue(parsedKey.data);
  if (typeof key !== "string") return null;
  return [key, decodeJsonValue(rawPair[1])] as const;
}

function decodeObjectEntries(value: object): object | null {
  const ownEntries = Object.entries(value);
  if (ownEntries.length !== 1 || ownEntries[0][0] !== OBJECT_ENTRIES_TAG) {
    return null;
  }
  const rawList: unknown = ownEntries[0][1];
  if (!Array.isArray(rawList)) return null;
  const decodedEntries = rawList.map(decodeEntryPair);
  if (decodedEntries.includes(null)) return null;
  return Object.fromEntries(decodedEntries.filter((entry) => entry !== null));
}

function decodeJsonObject(value: object): object {
  const entries = Object.entries(value);
  const decoded = entries.map(([, entry]) => decodeJsonValue(entry));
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
 * Decodes PostgreSQL JSON storage wrapper tags without validating a caller's domain schema.
 * 호출자의 도메인 스키마를 검증하지 않고 PostgreSQL JSON 저장소 래퍼 태그를 디코딩한다.
 *
 * @param value - Stored JSON value. 저장된 JSON 값.
 * @returns Decoded value. 디코딩된 값.
 */
export function decodeJsonValue(value?: unknown): unknown {
  if (Array.isArray(value)) {
    return mapJsonArrayCopyOnWrite(value, decodeJsonValue);
  }
  if (!value || typeof value !== "object") return value;

  const decodedText = decodeTextWrapper(value);
  if (decodedText !== null) return decodedText;

  const decodedEntries = decodeObjectEntries(value);
  if (decodedEntries !== null) return decodedEntries;

  return decodeJsonObject(value);
}
