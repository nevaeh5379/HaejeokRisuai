// Lorebook row mapping shared by the character and chat splitters/rebuilders.
// 캐릭터·채팅 분해기와 재조립기가 공유하는 로어북 행 매핑.

import type { z } from "zod";
import type { loreBook } from "../../../shared/protocol/domain/database.ts";
import type { LoreCachePayload } from "../domainSchemas.ts";
import {
  rawLoreEntrySchema,
  storedLoreRowSchema,
  type RawLoreEntry,
  type StoredLoreRow,
} from "../relationalCodecSchemas.ts";
import type { LoreEntryColumns } from "../relationalRows.ts";
import {
  coreBoolean,
  coreNumber,
  coreText,
  nullableBoolean,
  nullableNumber,
} from "./relationalCodecCore.ts";

/** Shape of a persisted lorebook cache payload. */
export type LoreCache = LoreCachePayload;

/** Lore columns produced by `splitLore`, without the owner columns. */
export type LoreRowFields = LoreEntryColumns;

/** Loose lorebook entry input accepted by `splitLore`. `splitLore`가 허용하는 유연한 로어북 항목 입력. */
export type RawLoreEntryInput = z.input<typeof rawLoreEntrySchema>;

/** Valid lorebook modes from a nullable legacy text value. 널 가능 레거시 문자열 값에서 해석한 유효 로어북 모드. */
function loreMode(value: string | null | undefined): loreBook["mode"] {
  if (value === "multiple") return "multiple";
  if (value === "constant") return "constant";
  if (value === "normal") return "normal";
  if (value === "child") return "child";
  if (value === "folder") return "folder";
  throw new Error(`Unsupported lorebook mode: ${String(value ?? "")}`);
}

/**
 * Normalizes a parsed lorebook cache payload, copying its string list.
 * 파싱된 로어북 캐시 페이로드를 문자열 목록 복사본으로 정규화한다.
 *
 * @param value - Parsed cache payload or nullish value. 파싱된 캐시 페이로드 또는 널 값.
 * @returns Normalized cache payload or `null`. 정규화된 캐시 페이로드 또는 `null`.
 */
function loreCachePayload(
  value: LoreCachePayload | null | undefined,
): LoreCachePayload | null {
  if (value === null || value === undefined) return null;
  return { key: value.key, data: [...value.data] };
}

/** Parses one legacy lorebook entry and flattens it into relation-row columns. 레거시 로어북 항목을 파싱해 관계 행 컬럼으로 평탄화한다. */
function loreRowFields(
  entry: RawLoreEntryInput,
  position: number,
): LoreRowFields {
  const data: RawLoreEntry = rawLoreEntrySchema.parse(entry);
  const caseSensitive = data.extentions?.risu_case_sensitive;
  return {
    position,
    lore_id: data.id ?? null,
    primary_key: coreText(data.key),
    secondary_key: coreText(data.secondkey),
    insert_order: coreNumber(data.insertorder, 0),
    comment: coreText(data.comment),
    content: coreText(data.content),
    mode: loreMode(data.mode),
    always_active: coreBoolean(data.alwaysActive, false),
    selective: coreBoolean(data.selective, false),
    case_sensitive: nullableBoolean(caseSensitive),
    activation_percent: nullableNumber(data.activationPercent),
    use_regex: nullableBoolean(data.useRegex),
    book_version: nullableNumber(data.bookVersion),
    folder: data.folder ?? null,
    cache_payload: loreCachePayload(data.loreCache),
  };
}

/** Splits lorebook entries into rows, spreading the owner columns into each. 소유자 컬럼을 각 행에 펼쳐 로어북 항목을 행으로 분해한다. */
export function splitLore<O extends object>(
  owner: O,
  entries: readonly RawLoreEntryInput[] = [],
): Array<O & LoreRowFields> {
  return entries.map((entry, position) => ({
    ...owner,
    ...loreRowFields(entry, position),
  }));
}

/** Required lorebook columns of one stored row. 저장된 로어북 행 하나의 필수 컬럼. */
function loreRequiredFields(row: StoredLoreRow): loreBook {
  return {
    key: coreText(row.primary_key),
    secondkey: coreText(row.secondary_key),
    insertorder: coreNumber(row.insert_order, 0),
    comment: coreText(row.comment),
    content: coreText(row.content),
    mode: loreMode(row.mode),
    alwaysActive: coreBoolean(row.always_active, false),
    selective: coreBoolean(row.selective, false),
  };
}

/** Optional lorebook columns of one stored row. 저장된 로어북 행 하나의 선택 컬럼. */
function applyLoreOptional(row: StoredLoreRow, lore: loreBook): loreBook {
  let result = lore;
  if (row.case_sensitive != null) {
    result = {
      ...result,
      extentions: {
        risu_case_sensitive: coreBoolean(row.case_sensitive, false),
      },
    };
  }
  if (row.activation_percent != null) {
    result = {
      ...result,
      activationPercent: coreNumber(row.activation_percent, 0),
    };
  }
  if (row.use_regex != null) {
    result = { ...result, useRegex: coreBoolean(row.use_regex, false) };
  }
  if (row.book_version != null) {
    result = { ...result, bookVersion: coreNumber(row.book_version, 0) };
  }
  if (row.lore_id != null) {
    result = { ...result, id: coreText(row.lore_id) };
  }
  if (row.folder != null) {
    result = { ...result, folder: coreText(row.folder) };
  }
  const cache = loreCachePayload(row.cache_payload);
  if (cache !== null) {
    result = { ...result, loreCache: cache };
  }
  return result;
}

/** Rebuilds one lorebook value from its stored row. 저장된 행에서 로어북 값 하나를 재조립한다. */
export function rebuildLore(row: object): loreBook {
  const parsed = storedLoreRowSchema.safeParse(row);
  if (!parsed.success) {
    throw new Error("Lorebook row must be an object");
  }
  const lore = loreRequiredFields(parsed.data);
  return applyLoreOptional(parsed.data, lore);
}
