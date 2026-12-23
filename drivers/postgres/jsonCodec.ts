import { z } from "zod";
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import { parseJsonValue } from "../../shared/protocol/jsonValue.ts";
import { asUnknownArray } from "../common/relationalRows.ts";

// Persisted tag values must remain compatible with previously stored data.
const TEXT_TAG = "__risu_pg_text_utf16le_v1_8e81b0b9__";
const OBJECT_ENTRIES_TAG = "__risu_pg_object_entries_v1_8e81b0b9__";
const SCRIPT_TAG = "__risu_pg_script_utf16le_v1_8e81b0b9__:";

const textWrapperSchema = z.strictObject({
  [TEXT_TAG]: z.string(),
});

const entriesWrapperSchema = z.strictObject({
  [OBJECT_ENTRIES_TAG]: z.array(z.unknown()),
});

function encodeScript(script: string): string;
function encodeScript(script?: unknown): unknown;
function encodeScript(script?: unknown): unknown {
  if (typeof script !== "string") return script;
  if (canUseText(script) && !script.startsWith(SCRIPT_TAG)) return script;

  return SCRIPT_TAG + Buffer.from(script, "utf16le").toString("base64");
}

function decodeScript(script: string): string;
function decodeScript(script?: unknown): unknown;
function decodeScript(script?: unknown): unknown {
  if (typeof script !== "string" || !script.startsWith(SCRIPT_TAG)) {
    return script;
  }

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

type TextWrapper = { [TEXT_TAG]: string };
type ObjectEntry = [string | TextWrapper, unknown];

/** True when a key would collide with a storage wrapper tag. */
function isReservedJsonKey(key: string): boolean {
  return key.includes("\0") || key === TEXT_TAG || key === OBJECT_ENTRIES_TAG;
}

function encodeObjectEntries(entries: readonly [string, unknown][]) {
  return {
    [OBJECT_ENTRIES_TAG]: entries.map(
      ([key, entry]): ObjectEntry => [
        encodeJsonValue(key),
        encodeJsonValue(entry),
      ],
    ),
  };
}

function encodeJsonObjectValue(value: object): unknown {
  const entries = Object.entries(value);
  if (entries.some(([key]) => isReservedJsonKey(key))) {
    return encodeObjectEntries(entries);
  }

  const encoded = entries.map(([, entry]) => encodeJsonValue(entry));
  const changed = encoded.findIndex(
    (next, index) => next !== entries[index][1],
  );
  if (changed === -1) return value;

  const result: JsonObject = {};
  for (let index = 0; index < entries.length; index++) {
    const next: unknown = index < changed ? entries[index][1] : encoded[index];
    result[entries[index][0]] = parseJsonValue(next) ?? null;
  }
  return result;
}

// Only unsafe strings are wrapped; unrelated values retain their original shape.
function encodeJsonValue(value: string): string | TextWrapper;
function encodeJsonValue(value?: unknown): unknown;
function encodeJsonValue(value?: unknown): unknown {
  if (typeof value === "string") {
    if (!value.includes("\0")) return value;

    return {
      [TEXT_TAG]: Buffer.from(value, "utf16le").toString("base64"),
    };
  }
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

function decodeEntryList(entries: JsonValue[]): JsonObject | null {
  const decoded: JsonObject = {};
  for (const element of entries) {
    if (!Array.isArray(element) || element.length !== 2) return null;

    const key = decodeJsonValue(element[0]);
    if (typeof key !== "string") return null;

    decoded[key] = parseJsonValue(decodeJsonValue(element[1])) ?? null;
  }
  return decoded;
}

function decodeObjectEntries(value: object): JsonObject | null {
  const parsed = entriesWrapperSchema.safeParse(value);
  if (!parsed.success) return null;
  const entries = asUnknownArray(parsed.data[OBJECT_ENTRIES_TAG]);
  if (!entries) return null;
  return decodeEntryList(entries);
}

function decodeJsonObject(value: object): object {
  const entries = Object.entries(value);
  const decoded = entries.map(([, entry]) => decodeJsonValue(entry));
  const changed = decoded.findIndex(
    (next, index) => next !== entries[index][1],
  );
  if (changed === -1) return value;

  const result: JsonObject = {};
  for (let index = 0; index < entries.length; index++) {
    const next: unknown = index < changed ? entries[index][1] : decoded[index];
    result[entries[index][0]] = parseJsonValue(next) ?? null;
  }
  return result;
}

function decodeJsonObjectValue(value: object): unknown {
  const decodedText = decodeTextWrapper(value);
  if (decodedText !== null) return decodedText;

  const decodedEntries = decodeObjectEntries(value);
  if (decodedEntries !== null) return decodedEntries;

  return decodeJsonObject(value);
}

// Decoding storage tags does not validate the caller's domain schema.
function decodeJsonValue(value?: unknown): unknown {
  if (Array.isArray(value)) {
    return mapJsonArrayCopyOnWrite(value, decodeJsonValue);
  }

  if (!value || typeof value !== "object") return value;

  return decodeJsonObjectValue(value);
}

function canUseText(value?: unknown): boolean {
  if (typeof value !== "string" || value.includes("\0")) return false;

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