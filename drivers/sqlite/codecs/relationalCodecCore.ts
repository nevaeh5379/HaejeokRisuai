// Cast-free value helpers shared by the relational codec family.
// Runtime values arrive as `unknown`; every helper below converts them into
// the concrete JSON/SQL shapes the writers and readers need, throwing on
// values the previous `any`-based codec would have handed to PostgreSQL.

import { decodeJsonValue, encodeJsonValue } from "../../postgres/jsonCodec.ts";
import {
  type AttributeRow,
} from "../../common/relationalRows.ts";
import { projectFields, withProperty } from "../../common/fieldProjection.ts";

/**
 * Reads an own enumerable property from an object by key.
 * 객체에서 키에 해당하는 열거 가능한 고유 속성 값을 읽는다.
 */
function readOwnField(source: object, key: string): unknown {
  for (const [entryKey, value] of Object.entries(source)) {
    if (entryKey === key) return value;
  }
  return undefined;
}

/** Parses JSON text, letting malformed input throw like the legacy codec. */
export function parseJsonLoose(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

export { projectFields };

/** Deep-checks a value (including object keys) for NUL code points. */
export function containsNul(
  value: unknown,
  seen: Set<object> = new Set(),
): boolean {
  if (typeof value === "string") return value.includes("\0");
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  return Object.entries(value).some(([key, entry]) => {
    if (key.includes("\0")) return true;
    return containsNul(entry, seen);
  });
}

/** Reads one field of a runtime item as a stored JSON value. */
export function itemField(item: unknown, key: string): unknown {
  if (!item || typeof item !== "object") return null;
  const value = readOwnField(item, key);
  return value === undefined ? null : value;
}

/** Reads one field of a runtime item as nullable text. */
export function itemTextOrNull(item: unknown, key: string): string | null {
  const value = itemField(item, key);
  if (value === null) return null;
  if (typeof value === "string") return value;
  throw new Error(`Expected text field "${key}"`);
}

/** Reads one required text field of a runtime item. */
export function itemText(item: unknown, key: string): string {
  const value = itemField(item, key);
  if (typeof value === "string") return value;
  throw new Error(`Expected text field "${key}"`);
}

/** Sorts relation rows by their `position` column like the legacy codec. */
export function positionOf(value: { position?: number | string | null }): number {
  const pos = value.position;
  if (typeof pos === "number" && Number.isFinite(pos)) return pos;
  if (typeof pos === "string" && pos.trim().length > 0) {
    const parsed = Number(pos);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/** Applies decoded attribute rows onto a rebuilt object. */
export function applyAttributes<T extends object>(
  target: T,
  rows: readonly { key: string; value: unknown }[] | undefined,
): T {
  if (!rows) return target;
  let result = target;
  for (const row of rows) {
    const decoded = decodeJson(row.value);
    result = withProperty(result, row.key, decoded ?? null);
  }
  return result;
}

/** Decodes a stored JSON payload that may still be serialized text. */
export function decodeJson(value: unknown): unknown {
  if (typeof value !== "string") return decodeJsonValue(value);
  try {
    const parsed: unknown = JSON.parse(value);
    return decodeJsonValue(parsed);
  } catch {
    return decodeJsonValue(value);
  }
}

/** Converts a runtime scalar column value, rejecting NUL text. */
export function scalarValue(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error("includes \\0.");
    return value;
  }
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value;
  throw new Error(`Unsupported scalar value: ${typeof value}`);
}

/** Required text field of a row (id-style columns). */
export function requireText(source: object, key: string): string {
  const value = readOwnField(source, key);
  if (typeof value === "string") return value;
  throw new Error(`Missing text field "${key}"`);
}

/** Required numeric field of a row (position-style columns). */
export function requireNumber(source: object, key: string): number {
  const value = readOwnField(source, key);
  if (typeof value === "number") return value;
  throw new Error(`Missing numeric field "${key}"`);
}

/** Nullable text column from a runtime value. */
export function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = scalarValue(value);
  if (typeof text === "string") return text;
  throw new Error("Expected nullable text column");
}

/**
 * Coerces a scalar value into a finite number, or `null` when absent or non-numeric.
 * Rejects strings containing NUL characters.
 * 스칼라 값을 유한 숫자로 변환하며, 값이 없거나 숫자가 아니면 `null`을 반환한다.
 * NUL 문자가 포함된 문자열은 거부한다.
 */
function parseOptionalNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error("includes \\0.");
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const BOOLEAN_TEXT_VALUES = new Map<string, boolean>([
  ["true", true],
  ["1", true],
  ["false", false],
  ["0", false],
]);

/**
 * Coerces a scalar value into a boolean, or `null` when absent or unrecognized.
 * Rejects strings containing NUL characters.
 * 스칼라 값을 불리언으로 변환하며, 값이 없거나 인식할 수 없으면 `null`을 반환한다.
 * NUL 문자가 포함된 문자열은 거부한다.
 */
function parseOptionalBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error("includes \\0.");
    return BOOLEAN_TEXT_VALUES.get(value.trim().toLowerCase()) ?? null;
  }
  return null;
}

/** Nullable numeric column from a runtime value. */
export function nullableNumber(value: unknown): number | null {
  return parseOptionalNumber(value);
}

/** Nullable boolean column from a runtime value. */
export function nullableBoolean(value: unknown): boolean | null {
  return parseOptionalBoolean(value);
}

/** Non-null text column with an empty-string default. */
export function coreText(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = scalarValue(value);
  if (typeof text === "string") return text;
  throw new Error("Expected text column");
}

/** Non-null numeric column with a numeric default. */
export function coreNumber(value: unknown, fallback: number): number {
  return parseOptionalNumber(value) ?? fallback;
}

/** Non-null boolean column with a boolean default. */
export function coreBoolean(value: unknown, fallback: boolean): boolean {
  return parseOptionalBoolean(value) ?? fallback;
}

/** Reads one relation list out of a runtime source, rejecting NUL values. */
export function relationalList(source: object, property: string): unknown {
  const value = readOwnField(source, property);
  if (!value) return [];
  if (containsNul(value)) throw new Error("includes \\0.");
  if (!Array.isArray(value)) {
    throw new Error(`PostgreSQL field "${property}" must be an array`);
  }
  return value;
}

/** Reads one related list of row objects, defaulting anything non-array to empty. */
export function relatedList(source: object, key: string): object[] {
  const value = readOwnField(source, key);
  if (!Array.isArray(value)) return [];
  const rows: object[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item: unknown = value[i];
    if (item !== null && typeof item === "object") rows.push(item);
  }
  return rows;
}

/** Maps list items through a row builder, skipping non-conforming items. */
export function mappedRows<T>(
  list: unknown,
  row: (item: unknown, position: number) => T | null,
): T[] {
  if (!Array.isArray(list)) return [];
  const rows: T[] = [];
  list.forEach((item: unknown, position) => {
    const built = row(item, position);
    if (built !== null) rows.push(built);
  });
  return rows;
}

/** Maps a list of strings through a row builder, skipping non-strings. */
export function stringRows<T>(
  list: unknown,
  row: (text: string, position: number) => T,
): T[] {
  return mappedRows(list, (item, position) =>
    typeof item === "string" ? row(item, position) : null,
  );
}

/** Shallow-copies runtime splitter input into a usable object. */
export function splitSource(data: unknown): object {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Splitter input data must be an object");
  }
  return data;
}

/** Marks every listed key consumed so it never becomes an attribute row. */
export function markConsumed(consumed: Set<string>, keys: readonly string[]): void {
  for (const key of keys) consumed.add(key);
}

/** Attribute rows for every source key not claimed by scalars/relations. */
export function remainingAttributeRows(
  source: object,
  consumed: ReadonlySet<string>,
): AttributeRow[] {
  const rows: AttributeRow[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (consumed.has(key)) continue;
    rows.push({ key, value: encodeJsonValue(value) ?? null });
  }
  return rows;
}
