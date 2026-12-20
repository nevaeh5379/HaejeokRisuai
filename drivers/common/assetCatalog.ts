"use strict";

import type {
  AssetCatalogEntry,
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogStats,
} from "../../shared/storage/src/sqlStorage.ts";
import type { AssetCatalogRow } from "./relationalRows.ts";
import { StoragePayloadError } from "./storageErrors.ts";
import { isArrayValue } from "./valueSchema.ts";

/** Largest byte size a catalog row may declare, matching the JS safe integer range. */
const MAX_SAFE_SIZE = Number.MAX_SAFE_INTEGER;

/**
 * Normalizes the key prefix used by catalog reads.
 *
 * Reads accept an empty prefix because "the whole catalog" is a legitimate
 * page, so the value is only checked for type and length.
 * 카탈로그 조회에 쓰는 키 접두사를 정규화합니다. 조회는 "카탈로그 전체"도 정상적인
 * 페이지이므로 빈 접두사를 허용하며, 타입과 길이만 검사합니다.
 *
 * @param prefix - Raw prefix from the caller. 호출자가 넘긴 접두사입니다.
 * @returns The trimmed prefix. 앞뒤 공백을 제거한 접두사입니다.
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
 *
 * An empty prefix would clear the whole catalog while leaving the mirror state
 * intact, and the resulting inconsistency is only recoverable by a full
 * resync. Full replacement therefore has to go through `replaceAll()`.
 * `assetCatalog.replace`에 쓰는 키 접두사를 검증합니다. 빈 접두사는 미러 상태를
 * 그대로 둔 채 카탈로그 전체를 비우고, 그 불일치는 전체 resync로만 복구됩니다.
 * 그래서 전체 교체는 `replaceAll()`로만 가능합니다.
 *
 * @param prefix - Raw prefix from the caller. 호출자가 넘긴 접두사입니다.
 * @returns The trimmed, non-empty prefix. 앞뒤 공백을 제거한 비어 있지 않은 접두사입니다.
 * @throws RangeError when the prefix is empty. 접두사가 비어 있으면 발생합니다.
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
 * Escapes a prefix so it matches literally in a `LIKE` comparison.
 *
 * Blob keys routinely contain `_`, which is a single-character wildcard, so an
 * unescaped prefix would match unrelated keys such as `a_b` matching `axb`.
 * 블롭 키에는 한 글자 와일드카드인 `_`가 흔히 들어갑니다. 이스케이프하지 않은
 * 접두사는 `a_b`가 `axb`까지 매칭하는 식으로 관계없는 키를 함께 가져옵니다.
 *
 * PostgreSQL은 기본 이스케이프 문자가 역슬래시이므로 그대로 쓸 수 있고,
 * SQLite는 호출부에서 `ESCAPE '\'`를 명시해야 합니다.
 *
 * @param prefix - Literal key prefix. 문자 그대로 비교할 키 접두사입니다.
 * @returns The prefix with wildcard characters escaped. 와일드카드를 이스케이프한 접두사입니다.
 */
export function escapeCatalogLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Validates a catalog page request and clamps it to a safe range.
 *
 * The limit is clamped rather than rejected because callers derive it from UI
 * page size, and a too-large page is exactly the memory problem this contract
 * exists to prevent.
 * 카탈로그 페이지 요청을 검증하고 안전한 범위로 제한합니다. 상한을 초과했다고
 * 거부하지 않고 제한하는 이유는 호출자가 UI 페이지 크기에서 값을 얻기 때문이며,
 * 과도한 페이지 크기는 이 계약이 막으려는 메모리 문제 그 자체입니다.
 *
 * @param options - Requested offset and limit. 요청한 시작 위치와 개수입니다.
 * @param maxLimit - Hard upper bound for one page. 한 페이지의 절대 상한입니다.
 * @returns A validated and clamped page window. 검증되고 제한된 페이지 구간입니다.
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
 * Validates catalog entries and removes duplicate keys.
 *
 * The last entry for a key wins, which keeps `replaceAll()` deterministic when
 * a blob store lists the same object twice.
 * 카탈로그 엔트리를 검증하고 중복 키를 제거합니다. 같은 키의 마지막 엔트리가
 * 남으므로, 블롭 저장소가 같은 객체를 두 번 나열해도 `replaceAll()`의 결과가
 * 결정적입니다.
 *
 * @param entries - Raw entries from the caller. 호출자가 넘긴 엔트리입니다.
 * @returns Entries in first-seen order, one per key. 첫 등장 순서를 유지한 채
 *   키당 하나씩 남긴 엔트리입니다.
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
 * Validates one blob key.
 *
 * Keys are compared byte for byte, so they are never trimmed or case-folded.
 * 블롭 키 하나를 검증합니다. 키는 바이트 단위로 비교되므로 앞뒤 공백 제거나
 * 대소문자 변환을 하지 않습니다.
 *
 * @param key - Raw key value. 원시 키 값입니다.
 * @returns The key unchanged. 변환하지 않은 키입니다.
 */
export function normalizeCatalogKey(key: string | undefined): string {
  if (typeof key !== "string" || key.length === 0) {
    throw new StoragePayloadError("asset catalog key must be a non-empty string");
  }
  return key;
}

/**
 * Validates a declared byte size.
 *
 * @param size - Raw size value. 원시 크기 값입니다.
 * @returns The size, or null when absent. 크기 값이거나, 없으면 null입니다.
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
 * Validates an opaque version tag.
 *
 * @param etag - Raw tag value. 원시 태그 값입니다.
 * @returns The tag, or null when absent. 태그 값이거나, 없으면 null입니다.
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
 * Converts a stored row into the catalog entry shape.
 *
 * Vendors report `size_bytes` as a bigint string and `updated_at` as a Date or
 * an ISO string, so both are coerced here instead of in every driver.
 * 저장된 행을 카탈로그 엔트리 형태로 변환합니다. 벤더마다 `size_bytes`는 bigint
 * 문자열로, `updated_at`은 Date 또는 ISO 문자열로 보고하므로, 두 값을 드라이버마다
 * 변환하지 않고 여기서 한 번만 변환합니다.
 *
 * @param row - Row read from the catalog table. 카탈로그 테이블에서 읽은 행입니다.
 * @returns The decoded catalog entry. 디코딩된 카탈로그 엔트리입니다.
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
 * Builds a page result from an already bounded slice.
 *
 * @param entries - Decoded entries of this page. 이 페이지의 디코딩된 엔트리입니다.
 * @param offset - Requested offset. 요청한 시작 위치입니다.
 * @param total - Total number of matching rows. 조건에 맞는 전체 행 수입니다.
 * @returns The page with its continuation flag. 이어질 페이지 여부를 포함한 페이지입니다.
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
 * Builds the catalog counters from an aggregate query row.
 *
 * @param row - Aggregate row with `total_objects` and `total_size`. `total_objects`와
 *   `total_size`를 담은 집계 행입니다.
 * @returns Catalog totals in the contract shape. 계약 형태의 카탈로그 집계 값입니다.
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
 * Coerces a numeric column into a safe non-negative integer.
 *
 * @param value - Column value as reported by the driver. 드라이버가 보고한 컬럼 값입니다.
 * @returns The number, or null when the value is unusable. 숫자이거나, 값을 쓸 수 없으면 null입니다.
 */
function toSafeSize(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.min(Math.floor(parsed), MAX_SAFE_SIZE);
}

/**
 * Coerces a timestamp column into epoch milliseconds.
 *
 * @param value - Timestamp as a Date or an ISO string. Date 또는 ISO 문자열인 타임스탬프입니다.
 * @returns Epoch milliseconds, or null when unrecorded. 에포크 밀리초이거나, 기록되지 않았으면 null입니다.
 */
function toEpochMillis(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}
