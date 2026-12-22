// Lorebook row mapping shared by the character and chat splitters/rebuilders.

import { z } from "zod";
import type { loreBook } from "../../../shared/protocol/domain/database.ts";
import type { JsonValue } from "../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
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

const loreExtentionsSchema = z.looseObject({
  risu_case_sensitive: z.unknown().optional(),
});

const rawLoreEntrySchema = z.looseObject({
  id: z.unknown().optional(),
  key: z.unknown().optional(),
  secondkey: z.unknown().optional(),
  insertorder: z.unknown().optional(),
  comment: z.unknown().optional(),
  content: z.unknown().optional(),
  mode: z.unknown().optional(),
  alwaysActive: z.unknown().optional(),
  selective: z.unknown().optional(),
  extentions: z.unknown().optional(),
  activationPercent: z.unknown().optional(),
  useRegex: z.unknown().optional(),
  bookVersion: z.unknown().optional(),
  folder: z.unknown().optional(),
  loreCache: z.unknown().optional(),
});

const storedLoreRowSchema = z.looseObject({
  primary_key: z.unknown().optional(),
  secondary_key: z.unknown().optional(),
  insert_order: z.unknown().optional(),
  comment: z.unknown().optional(),
  content: z.unknown().optional(),
  mode: z.unknown().optional(),
  always_active: z.unknown().optional(),
  selective: z.unknown().optional(),
  case_sensitive: z.unknown().optional(),
  activation_percent: z.unknown().optional(),
  use_regex: z.unknown().optional(),
  book_version: z.unknown().optional(),
  lore_id: z.unknown().optional(),
  folder: z.unknown().optional(),
  cache_payload: z.unknown().optional(),
});

type StoredLoreRow = z.infer<typeof storedLoreRowSchema>;

function caseSensitiveOf(rawExtentions: unknown): boolean | null {
  const parsed = loreExtentionsSchema.safeParse(rawExtentions);
  if (!parsed.success) return null;
  return nullableBoolean(parsed.data.risu_case_sensitive);
}

/** Flattens one lorebook entry into relation-row columns. */
function loreRowFields(entry: JsonValue, position: number): LoreRowFields {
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
  entries: readonly JsonValue[] = [],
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

function loreCacheText(item: JsonValue): string {
  if (typeof item === "string") return item;
  throw new Error("Lorebook cache data must contain text");
}

function loreCache(row: StoredLoreRow): loreBook["loreCache"] {
  const cache = parseJsonObject(row.cache_payload);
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