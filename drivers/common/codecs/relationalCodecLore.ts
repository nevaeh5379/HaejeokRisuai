// Lorebook row mapping shared by the character and chat splitters/rebuilders.
// 캐릭터·채팅 분해기와 재조립기가 공유하는 로어북 행 매핑.

import type { loreBook } from "../../../shared/protocol/domain/database.ts";
import type { LoreCachePayload } from "../domainSchemas.ts";
import type { LoreEntryColumns } from "../relationalRows.ts";
import { coreText, nullableNumber } from "./relationalCodecCore.ts";

/** Shape of a persisted lorebook cache payload. */
export type LoreCache = LoreCachePayload;

/** Lore columns produced by `splitLore`, without the owner columns. */
export type LoreRowFields = LoreEntryColumns;

/**
 * Normalizes a lorebook cache payload, copying its string list.
 * 로어북 캐시 페이로드를 문자열 목록 복사본으로 정규화한다.
 *
 * @param value - Cache payload or nullish value. 캐시 페이로드 또는 널 값.
 * @returns Normalized cache payload or `null`. 정규화된 캐시 페이로드 또는 `null`.
 */
function loreCachePayload(
  value: LoreCachePayload | null | undefined,
): LoreCachePayload | null {
  if (value === null || value === undefined) return null;
  return { key: value.key, data: [...value.data] };
}

/**
 * Flattens one domain lorebook entry into relation-row columns.
 * 도메인 로어북 항목 하나를 관계 행 컬럼으로 평탄화한다.
 *
 * @param entry - Domain lorebook entry. 도메인 로어북 항목.
 * @param position - Zero-based position in the owning list. 소유 목록 내 0 기반 위치.
 * @returns Lore entry column values without owner columns. 소유자 컬럼을 제외한 로어 항목 컬럼 값.
 */
function loreRowFields(entry: loreBook, position: number): LoreRowFields {
  const caseSensitive = entry.extentions?.risu_case_sensitive;
  return {
    position,
    lore_id: entry.id ?? null,
    primary_key: coreText(entry.key),
    secondary_key: coreText(entry.secondkey),
    insert_order: Number.isFinite(entry.insertorder) ? entry.insertorder : 0,
    comment: coreText(entry.comment),
    content: coreText(entry.content),
    mode: entry.mode,
    always_active: entry.alwaysActive,
    selective: entry.selective,
    case_sensitive: caseSensitive ?? null,
    activation_percent: nullableNumber(entry.activationPercent),
    use_regex: entry.useRegex ?? null,
    book_version: nullableNumber(entry.bookVersion),
    folder: entry.folder ?? null,
    cache_payload: loreCachePayload(entry.loreCache),
  };
}

/**
 * Splits domain lorebook entries into SQL relation rows, spreading the owner columns into each.
 * 도메인 로어북 항목을 SQL 관계 행으로 분해하며, 소유자 컬럼을 각 행에 펼친다.
 *
 * @param owner - Owner columns to spread onto every row. 모든 행에 펼칠 소유자 컬럼.
 * @param entries - Domain lorebook entries to split. 분해할 도메인 로어북 항목 목록.
 * @returns Array of relational lore rows. 관계형 로어 행 배열.
 */
export function splitLore<O extends object>(
  owner: O,
  entries: readonly loreBook[] = [],
): Array<O & LoreRowFields> {
  return entries.map((entry, position) => ({
    ...owner,
    ...loreRowFields(entry, position),
  }));
}

/**
 * Builds the required domain lorebook fields from a typed SQL lore row.
 * 타입된 SQL 로어 행에서 필수 도메인 로어북 필드를 생성한다.
 *
 * @param row - Typed SQL lore entry row. 타입된 SQL 로어 항목 행.
 * @returns Base domain lorebook object. 기본 도메인 로어북 객체.
 */
function loreRequiredFields(row: LoreRowFields): loreBook {
  return {
    key: coreText(row.primary_key),
    secondkey: coreText(row.secondary_key),
    insertorder: Number.isFinite(row.insert_order) ? row.insert_order : 0,
    comment: coreText(row.comment),
    content: coreText(row.content),
    mode: row.mode,
    alwaysActive: row.always_active,
    selective: row.selective,
  };
}

/**
 * Applies nullable SQL lore columns as optional fields on a rebuilt lorebook object.
 * 널 가능 SQL 로어 컬럼을 재조립된 로어북 객체의 선택 필드로 적용한다.
 *
 * @param row - Typed SQL lore entry row. 타입된 SQL 로어 항목 행.
 * @param lore - Base domain lorebook object. 기본 도메인 로어북 객체.
 * @returns Completed domain lorebook object. 완성된 도메인 로어북 객체.
 */
function applyLoreOptional(row: LoreRowFields, lore: loreBook): loreBook {
  let result = lore;
  if (row.case_sensitive !== null) {
    result = {
      ...result,
      extentions: { risu_case_sensitive: row.case_sensitive },
    };
  }
  if (row.activation_percent !== null && Number.isFinite(row.activation_percent)) {
    result = { ...result, activationPercent: row.activation_percent };
  }
  if (row.use_regex !== null) {
    result = { ...result, useRegex: row.use_regex };
  }
  if (row.book_version !== null && Number.isFinite(row.book_version)) {
    result = { ...result, bookVersion: row.book_version };
  }
  if (row.lore_id !== null) {
    result = { ...result, id: coreText(row.lore_id) };
  }
  if (row.folder !== null) {
    result = { ...result, folder: coreText(row.folder) };
  }
  const cache = loreCachePayload(row.cache_payload);
  if (cache !== null) {
    result = { ...result, loreCache: cache };
  }
  return result;
}

/**
 * Rebuilds one domain lorebook value directly from a typed SQL lore row.
 * 타입된 SQL 로어 행에서 도메인 로어북 값 하나를 직접 재조립한다.
 *
 * @param row - Typed SQL lore entry row. 타입된 SQL 로어 항목 행.
 * @returns Rebuilt domain lorebook entry. 재조립된 도메인 로어북 항목.
 */
export function rebuildLore(row: LoreRowFields): loreBook {
  return applyLoreOptional(row, loreRequiredFields(row));
}
