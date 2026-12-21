"use strict";

import type {
  AssetCatalogEntry,
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogStats,
} from "../../shared/storage/src/sqlStorage.ts";
import type { AssetCatalogRow } from "./relationalRows.ts";
import { StoragePayloadError } from "./storageErrors.ts";
import { isArrayValue } from "./valueGuards.ts";

/** Largest byte size a catalog row may declare, matching the JS safe integer range. */
const MAX_SAFE_SIZE = Number.MAX_SAFE_INTEGER;

/**
 * Normalizes the key prefix used by catalog reads.
 * Reads accept an empty prefix to list the whole catalog, so only type and length are checked.
 * 카탈로그 조회에 쓰는 키 접두사를 정규화한다. 조회는 전체 목록을 위해 빈 접두사를 허용하므로 타입과 길이만 검사한다.
 *
 * @param prefix - Raw prefix. 원시 접두사.
 * @returns Trimmed prefix. 앞뒤 공백을 제거한 접두사.
 */
export function normalizeCatalogReadPrefix(prefix: string): string {
  if (typeof prefix !== "string") {
    throw new StoragePayloadError("asset catalog prefix must be a string");
  }
  const trimmed = prefix.trim();
  if (trimmed.length > 1024) {
    throw new StoragePayloadError(
      "asset catalog prefix must be 1024 characters or fewer",
    );
  }
  return trimmed;
}

/**
 * Validates the key prefix used by {@link ISqlStorage.assetCatalog.replace}.
 * An empty prefix would clear the catalog while leaving mirror state intact; use `replaceAll()` for full replacement.
 * `assetCatalog.replace`에 쓰는 키 접두사를 검증한다. 빈 접두사는 미러 상태를 남긴 채 카탈로그 전체를 비우므로 전체 교체는 `replaceAll()`로 해야 한다.
 *
 * @param prefix - Raw prefix. 원시 접두사.
 * @returns Trimmed non-empty prefix. 앞뒤 공백을 제거한 비어 있지 않은 접두사.
 * @throws RangeError when the prefix is empty. 접두사가 비어 있으면 발생한다.
 */
export function requireCatalogWritePrefix(prefix: string): string {
  const trimmed = normalizeCatalogReadPrefix(prefix);
  if (trimmed.length === 0) {
    throw new RangeError(
      "assetCatalog.replace requires a non-empty prefix; use replaceAll() to replace the whole catalog",
    );
  }
  return trimmed;
}

/**
 * Escapes `LIKE` wildcard characters (`\`, `%`, `_`) in a prefix so it matches literally.
 * PostgreSQL uses backslash by default; SQLite callers must specify `ESCAPE '\'`.
 * `LIKE` 비교에서 접두사가 문자 그대로 매칭되도록 와일드카드(`\`, `%`, `_`)를 이스케이프한다.
 * PostgreSQL은 역슬래시를 기본 이스케이프로 쓰며, SQLite 호출부는 `ESCAPE '\'`를 명시해야 한다.
 *
 * @param prefix - Literal key prefix. 문자 그대로 비교할 키 접두사.
 * @returns Escaped prefix. 이스케이프된 접두사.
 */
export function escapeCatalogLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Validates a catalog page request and clamps `limit` to `maxLimit`.
 * 카탈로그 페이지 요청을 검증하고 `limit`을 `maxLimit` 이하로 제한한다.
 *
 * @param options - Requested offset and limit. 요청한 시작 위치와 개수.
 * @param maxLimit - Upper bound for one page. 한 페이지의 상한.
 * @returns Validated and clamped page window. 검증되고 제한된 페이지 구간.
 */
export function normalizeCatalogPageWindow(
  options: { offset: number; limit: number },
  maxLimit = 1000,
): { offset: number; limit: number } {
  const offset = Math.floor(Number(options.offset));
  const limit = Math.floor(Number(options.limit));
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new StoragePayloadError(
      "asset catalog offset must be a non-negative integer",
    );
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new StoragePayloadError(
      "asset catalog limit must be a non-negative integer",
    );
  }
  return { offset, limit: Math.min(limit, maxLimit) };
}

/**
 * Validates catalog entries and deduplicates by key (last entry wins, first-seen order kept).
 * 카탈로그 엔트리를 검증하고 키 기준으로 중복을 제거한다(마지막 엔트리 우선, 첫 등장 순서 유지).
 *
 * @param entries - Raw entries. 원시 엔트리 목록.
 * @returns Deduplicated entries. 중복 제거된 엔트리 목록.
 */
export function normalizeCatalogEntries(
  entries: readonly (AssetCatalogInput | null | undefined)[],
): AssetCatalogInput[] {
  if (!isArrayValue(entries)) {
    throw new StoragePayloadError("asset catalog entries must be an array");
  }

  const byKey = new Map<string, AssetCatalogInput>();
  for (const entry of entries) {
    const key = normalizeCatalogKey(entry?.key);
    byKey.set(key, {
      key,
      size: normalizeCatalogSize(entry?.size),
      etag: normalizeCatalogEtag(entry?.etag),
    });
  }
  return [...byKey.values()];
}

/**
 * Validates a blob key without trimming or case-folding.
 * 블롭 키를 앞뒤 공백 제거나 대소문자 변환 없이 검증한다.
 */
export function normalizeCatalogKey(key: string | undefined): string {
  if (typeof key !== "string" || key.length === 0) {
    throw new StoragePayloadError("asset catalog key must be a non-empty string");
  }
  return key;
}

/**
 * Validates a declared byte size, returning `null` when absent.
 * 선언된 바이트 크기를 검증하며 값이 없으면 `null`을 반환한다.
 */
export function normalizeCatalogSize(
  size: number | null | undefined,
): number | null {
  if (size === undefined || size === null) return null;
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SAFE_SIZE) {
    throw new StoragePayloadError(
      "asset catalog size must be a non-negative safe integer",
    );
  }
  return size;
}

/**
 * Validates an opaque version tag, returning `null` when absent.
 * 불투명 버전 태그를 검증하며 값이 없으면 `null`을 반환한다.
 */
export function normalizeCatalogEtag(
  etag: string | null | undefined,
): string | null {
  if (etag === undefined || etag === null) return null;
  if (typeof etag !== "string" || etag.length > 1024) {
    throw new StoragePayloadError(
      "asset catalog etag must be a string of 1024 characters or fewer",
    );
  }
  return etag;
}

/**
 * Converts a stored catalog row into an {@link AssetCatalogEntry}, coercing driver-dependent `size_bytes` and `updated_at` formats.
 * 저장된 카탈로그 행을 {@link AssetCatalogEntry}로 변환하며 드라이버마다 다른 `size_bytes`와 `updated_at` 형식을 정규화한다.
 */
export function decodeCatalogEntry(row: AssetCatalogRow): AssetCatalogEntry {
  return {
    key: row.asset_key,
    size: toSafeSize(row.size_bytes),
    etag: row.etag,
    updatedAt: toEpochMillis(row.updated_at),
  };
}

/**
 * Builds a catalog page result with `hasMore` computed from `offset`, `entries.length`, and `total`.
 * `offset`, `entries.length`, `total`로부터 `hasMore`를 계산해 카탈로그 페이지 결과를 만든다.
 */
export function buildCatalogPage(
  entries: AssetCatalogEntry[],
  offset: number,
  total: number,
): AssetCatalogPage {
  return {
    entries,
    offset,
    total,
    hasMore: offset + entries.length < total,
  };
}

/**
 * Builds catalog counters from an aggregate query row.
 * 집계 쿼리 행에서 카탈로그 집계 값을 만든다.
 */
export function buildCatalogStats(row: {
  total_objects: number | string | null;
  total_size: number | string | null;
}): AssetCatalogStats {
  return {
    totalObjects: toSafeSize(row.total_objects) ?? 0,
    totalSizeBytes: toSafeSize(row.total_size) ?? 0,
  };
}

/**
 * Coerces a numeric column into a non-negative integer, or `null` when invalid.
 * 숫자 컬럼을 음이 아닌 정수로 변환하며 유효하지 않으면 `null`을 반환한다.
 */
function toSafeSize(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.min(Math.floor(parsed), MAX_SAFE_SIZE);
}

/**
 * Coerces a timestamp column into epoch milliseconds, or `null` when unrecorded.
 * 타임스탬프 컬럼을 에포크 밀리초로 변환하며 기록되지 않았으면 `null`을 반환한다.
 */
function toEpochMillis(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}
