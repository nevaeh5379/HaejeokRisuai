// Lorebook row mapping shared by the character and chat splitters/rebuilders.

import type { loreBook } from "../../shared/protocol/domain/database.ts";
import type { JsonValue } from "../../shared/protocol/json.ts";
import { parseJsonObject } from "../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import {
  coreBoolean,
  coreNumber,
  coreText,
  itemText,
  itemTextOrNull,
  nullableBoolean,
  nullableNumber,
} from "./relationalCodecCore.ts";

/** Shape of a persisted lorebook cache payload. */
export type LoreCache = { key: string; data: string[] };

/** Lore columns produced by `splitLore`, without the owner columns. */
export type LoreRowFields = {
  position: number;
  lore_id: string | null;
  primary_key: string;
  secondary_key: string;
  insert_order: number;
  comment: string;
  content: string;
  mode: loreBook["mode"];
  always_active: boolean;
  selective: boolean;
  case_sensitive: boolean | null;
  activation_percent: number | null;
  use_regex: boolean | null;
  book_version: number | null;
  folder: string | null;
  cache_payload: LoreCache | null;
};

/** Valid lorebook modes; literal comparisons narrow `unknown` cast-free. */
function loreMode(value: unknown): loreBook["mode"] {
  if (value === "multiple") return "multiple";
  if (value === "constant") return "constant";
  if (value === "normal") return "normal";
  if (value === "child") return "child";
  if (value === "folder") return "folder";
  throw new Error(`Unsupported lorebook mode: ${String(value)}`);
}

function loreCachePayload(value: unknown): LoreCache | null {
  if (value === null || value === undefined) return null;
  const cache = parseJsonObject(value);
  if (!cache) throw new Error("Lorebook cache payload must be an object");
  const key = cache.key;
  const data = cache.data;
  if (typeof key !== "string" || !Array.isArray(data)) {
    throw new Error("Invalid lorebook cache payload");
  }
  return { key, data: data.map(loreCacheText) };
}

function caseSensitiveOf(entry: object): boolean | null {
  const extentions = objectProperty(entry, "extentions");
  if (!extentions || typeof extentions !== "object") return null;
  return nullableBoolean(objectProperty(extentions, "risu_case_sensitive"));
}

/** Flattens one lorebook entry into relation-row columns. */
function loreRowFields(entry: JsonValue, position: number): LoreRowFields {
  if (!entry || typeof entry !== "object") {
    throw new Error("Lorebook entry must be an object");
  }
  return {
    position,
    lore_id: itemTextOrNull(entry, "id"),
    primary_key: coreText(objectProperty(entry, "key")),
    secondary_key: coreText(objectProperty(entry, "secondkey")),
    insert_order: coreNumber(objectProperty(entry, "insertorder"), 0),
    comment: coreText(objectProperty(entry, "comment")),
    content: coreText(objectProperty(entry, "content")),
    mode: loreMode(objectProperty(entry, "mode") ?? "normal"),
    always_active: coreBoolean(objectProperty(entry, "alwaysActive"), false),
    selective: coreBoolean(objectProperty(entry, "selective"), false),
    case_sensitive: caseSensitiveOf(entry),
    activation_percent: nullableNumber(objectProperty(entry, "activationPercent")),
    use_regex: nullableBoolean(objectProperty(entry, "useRegex")),
    book_version: nullableNumber(objectProperty(entry, "bookVersion")),
    folder: itemTextOrNull(entry, "folder"),
    cache_payload: loreCachePayload(objectProperty(entry, "loreCache")),
  };
}

/** Splits lorebook entries into rows, spreading the owner columns into each. */
export function splitLore<O extends object>(
  owner: O,
  entries: readonly JsonValue[] = [],
): Array<O & LoreRowFields> {
  return entries.map((entry, position) => ({
    ...owner,
    ...loreRowFields(entry, position),
  }));
}

/** Required lorebook columns of one stored row. */
function loreRequiredFields(row: object): loreBook {
  return {
    key: itemText(row, "primary_key"),
    secondkey: itemText(row, "secondary_key"),
    insertorder: coreNumber(objectProperty(row, "insert_order"), 0),
    comment: itemText(row, "comment"),
    content: itemText(row, "content"),
    mode: loreMode(objectProperty(row, "mode")),
    alwaysActive: coreBoolean(objectProperty(row, "always_active"), false),
    selective: coreBoolean(objectProperty(row, "selective"), false),
  };
}

function loreCacheText(item: JsonValue): string {
  if (typeof item === "string") return item;
  throw new Error("Lorebook cache data must contain text");
}

function loreCache(row: object): loreBook["loreCache"] {
  const cache = parseJsonObject(objectProperty(row, "cache_payload"));
  if (!cache) return undefined;
  const key = cache.key;
  const data = cache.data;
  if (typeof key !== "string" || !Array.isArray(data)) return undefined;
  return { key, data: data.map(loreCacheText) };
}

/** True when a stored column carries a value (SQL NULL or a missing key). */
function isPresent(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/** Optional lorebook columns of one stored row. */
function applyLoreOptional(row: object, lore: loreBook): void {
  const caseSensitive = objectProperty(row, "case_sensitive");
  if (isPresent(caseSensitive)) {
    lore.extentions = { risu_case_sensitive: coreBoolean(caseSensitive, false) };
  }
  const activationPercent = objectProperty(row, "activation_percent");
  if (isPresent(activationPercent)) {
    lore.activationPercent = coreNumber(activationPercent, 0);
  }
  const useRegex = objectProperty(row, "use_regex");
  if (isPresent(useRegex)) {
    lore.useRegex = coreBoolean(useRegex, false);
  }
  const bookVersion = objectProperty(row, "book_version");
  if (isPresent(bookVersion)) {
    lore.bookVersion = coreNumber(bookVersion, 0);
  }
  const loreId = objectProperty(row, "lore_id");
  if (isPresent(loreId)) lore.id = itemText(row, "lore_id");
  const folder = objectProperty(row, "folder");
  if (isPresent(folder)) {
    lore.folder = itemText(row, "folder");
  }
  const cache = loreCache(row);
  if (cache !== undefined) lore.loreCache = cache;
}

/** Rebuilds one lorebook value from its stored row. */
export function rebuildLore(row: unknown): loreBook {
  if (!row || typeof row !== "object") {
    throw new Error("Lorebook row must be an object");
  }
  const lore = loreRequiredFields(row);
  applyLoreOptional(row, lore);
  return lore;
}