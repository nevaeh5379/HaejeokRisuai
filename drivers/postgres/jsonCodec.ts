import { z } from "zod";

// Persisted tag values must remain compatible with previously stored data.
const TEXT_TAG = "__risu_pg_text_utf16le_v1_8e81b0b9__";
const OBJECT_ENTRIES_TAG = "__risu_pg_object_entries_v1_8e81b0b9__";
const SCRIPT_TAG = "__risu_pg_script_utf16le_v1_8e81b0b9__:";

const textWrapperSchema = z.strictObject({
  [TEXT_TAG]: z.string(),
});
const encodedKeySchema = z.union([z.string(), textWrapperSchema]);

type TextWrapper = { [TEXT_TAG]: string };

/**
 * Encodes a plugin script containing NUL or lone surrogates using UTF-16LE base64.
 * NUL 또는 단독 서로게이트가 포함된 플러그인 스크립트를 UTF-16LE base64로 인코딩한다.
 *
 * @param script - Raw plugin script source. 원시 플러그인 스크립트 소스.
 * @returns Storage-safe script string. 저장소 안전 스크립트 문자열.
 */
function encodeScript(script: string): string {
  if (canUseText(script) && !script.startsWith(SCRIPT_TAG)) return script;
  return SCRIPT_TAG + Buffer.from(script, "utf16le").toString("base64");
}

/**
 * Decodes a UTF-16LE base64 encoded plugin script back to its original string.
 * UTF-16LE base64로 인코딩된 플러그인 스크립트를 원본 문자열로 디코딩한다.
 *
 * @param script - Stored plugin script string. 저장된 플러그인 스크립트 문자열.
 * @returns Decoded plugin script source. 디코딩된 플러그인 스크립트 소스.
 */
function decodeScript(script: string): string {
  if (!script.startsWith(SCRIPT_TAG)) return script;
  const encoded = script.slice(SCRIPT_TAG.length);
  const buffer = Buffer.from(encoded, "base64");
  if (buffer.length % 2 !== 0 || buffer.toString("base64") !== encoded) {
    return script;
  }
  return buffer.toString("utf16le");
}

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

// Only unsafe strings are wrapped; unrelated values retain their original shape.
function encodeJsonValue(value?: unknown): unknown {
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

// Decoding storage tags does not validate the caller's domain schema.
function decodeJsonValue(value?: unknown): unknown {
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

/**
 * Returns whether a string can be stored directly as UTF-8 text in Postgres.
 * 문자열을 Postgres UTF-8 텍스트로 직접 저장할 수 있는지 반환한다.
 *
 * @param value - String to inspect. 검사할 문자열.
 * @returns `true` when free of NUL bytes and lone surrogates. NUL과 단독 서로게이트가 없으면 `true`.
 */
function canUseText(value: string): boolean {
  if (value.includes("\0")) return false;
  // A UTF-8 round trip fails exactly for lone surrogates, the same values
  // `String.prototype.isWellFormed` rejects, without needing a lib hook.
  return Buffer.from(value, "utf8").toString("utf8") === value;
}

export {
  canUseText,
  decodeScript,
  decodeJsonValue,
  encodeScript,
  encodeJsonValue,
};
