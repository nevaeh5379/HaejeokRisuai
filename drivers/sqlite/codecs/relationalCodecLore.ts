// Lorebook row mapping shared by the character and chat splitters/rebuilders.

import type { loreBook } from "../../../shared/protocol/domain/database.ts";
import {
  loreCacheSchema,
  type LoreCachePayload,
} from "../../common/domainSchemas.ts";
import {
  loreExtentionsSchema,
  rawLoreEntrySchema,
  storedLoreRowSchema,
  type RawLoreEntry,
  type StoredLoreRow,
} from "../../common/relationalCodecSchemas.ts";
import type { LoreEntryColumns } from "../../common/relationalRows.ts";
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
export type LoreCache = LoreCachePayload;

/** Lore columns produced by `splitLore`, without the owner columns. */
export type LoreRowFields = LoreEntryColumns;

/** Valid lorebook modes; literal comparisons narrow `unknown` cast-free. */
function loreMode(value: unknown): loreBook["mode"] {
  if (value === "multiple") return "multiple";
  if (value === "constant") return "constant";
  if (value === "normal") return "normal";
  if (value === "child") return "child";
  if (value === "folder") return "folder";
  throw new Error(`Unsupported lorebook mode: ${String(value)}`);
}

function loreCachePayload(value: unknown): LoreCachePayload | null {
  if (value === null || value === undefined) return null;
  const parsed = loreCacheSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("Invalid lorebook cache payload");
  }
  return { key: parsed.data.key, data: parsed.data.data };
}

function caseSensitiveOf(rawExtentions: unknown): boolean | null {
  const parsed = loreExtentionsSchema.safeParse(rawExtentions);
  if (!parsed.success) return null;
  return nullableBoolean(parsed.data.risu_case_sensitive);
}

/** Flattens one lorebook entry into relation-row columns. */
function loreRowFields(entry: unknown, position: number): LoreRowFields {
  const parsed = rawLoreEntrySchema.safeParse(entry);
  if (!parsed.success) {
    throw new Error("Lorebook entry must be an object");
  }
  const data = parsed.data;
  return {
    position,
    lore_id: itemTextOrNull(data, "id"),
    primary_key: coreText(data.key),
    secondary_key: coreText(data.secondkey),
    insert_order: coreNumber(data.insertorder, 0),
    comment: coreText(data.comment),
    content: coreText(data.content),
    mode: loreMode(data.mode ?? "normal"),
    always_active: coreBoolean(data.alwaysActive, false),
    selective: coreBoolean(data.selective, false),
    case_sensitive: caseSensitiveOf(data.extentions),
    activation_percent: nullableNumber(data.activationPercent),
    use_regex: nullableBoolean(data.useRegex),
    book_version: nullableNumber(data.bookVersion),
    folder: itemTextOrNull(data, "folder"),
    cache_payload: loreCachePayload(data.loreCache),
  };
}

/** Splits lorebook entries into rows, spreading the owner columns into each. */
export function splitLore<O extends object>(
  owner: O,
  entries: readonly RawLoreEntry[] = [],
): Array<O & LoreRowFields> {
  return entries.map((entry, position) => ({
    ...owner,
    ...loreRowFields(entry, position),
  }));
}

/** Required lorebook columns of one stored row. */
function loreRequiredFields(row: StoredLoreRow): loreBook {
  return {
    key: itemText(row, "primary_key"),
    secondkey: itemText(row, "secondary_key"),
    insertorder: coreNumber(row.insert_order, 0),
    comment: itemText(row, "comment"),
    content: itemText(row, "content"),
    mode: loreMode(row.mode),
    alwaysActive: coreBoolean(row.always_active, false),
    selective: coreBoolean(row.selective, false),
  };
}

function loreCacheText(item: unknown): string {
  if (typeof item === "string") return item;
  throw new Error("Lorebook cache data must contain text");
}

function loreCache(row: StoredLoreRow): loreBook["loreCache"] {
  const parsed = loreCacheSchema.safeParse(row.cache_payload);
  if (!parsed.success) return undefined;
  return { key: parsed.data.key, data: parsed.data.data.map(loreCacheText) };
}

/** True when a stored column carries a value (SQL NULL or a missing key). */
function isPresent(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/** Optional lorebook columns of one stored row. */
function applyLoreOptional(row: StoredLoreRow, lore: loreBook): void {
  if (isPresent(row.case_sensitive)) {
    lore.extentions = {
      risu_case_sensitive: coreBoolean(row.case_sensitive, false),
    };
  }
  if (isPresent(row.activation_percent)) {
    lore.activationPercent = coreNumber(row.activation_percent, 0);
  }
  if (isPresent(row.use_regex)) {
    lore.useRegex = coreBoolean(row.use_regex, false);
  }
  if (isPresent(row.book_version)) {
    lore.bookVersion = coreNumber(row.book_version, 0);
  }
  if (isPresent(row.lore_id)) lore.id = itemText(row, "lore_id");
  if (isPresent(row.folder)) {
    lore.folder = itemText(row, "folder");
  }
  const cache = loreCache(row);
  if (cache !== undefined) lore.loreCache = cache;
}

/** Rebuilds one lorebook value from its stored row. */
export function rebuildLore(row: unknown): loreBook {
  const parsed = storedLoreRowSchema.safeParse(row);
  if (!parsed.success) {
    throw new Error("Lorebook row must be an object");
  }
  const lore = loreRequiredFields(parsed.data);
  applyLoreOptional(parsed.data, lore);
  return lore;
}
