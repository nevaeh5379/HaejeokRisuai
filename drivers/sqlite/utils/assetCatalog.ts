"use strict";

import {
  buildCatalogPage,
  buildCatalogStats,
  decodeCatalogEntry,
  escapeCatalogLikePrefix,
  normalizeCatalogEntries,
  normalizeCatalogPageWindow,
  normalizeCatalogReadPrefix,
  requireCatalogWritePrefix,
} from "../../common/assetCatalog.ts";
import { SQL_BATCH_ROWS } from "../../common/sqlDialect.ts";
import type {
  AssetCatalogEntry,
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogState,
  AssetCatalogStats,
} from "../../../shared/storage/src/sqlStorage.ts";
import type { AssetCatalogRow } from "../../common/relationalRows.ts";
import type { ISqliteExecutor } from "../adapters/executor.ts";

/**
 * Reads the catalog mirror state.
 *
 * SQLite stores the timestamp as integer milliseconds, so it is converted here
 * rather than in the shared decoder.
 * 카탈로그 미러 상태를 읽습니다. SQLite는 타임스탬프를 정수 밀리초로 저장하므로,
 * 공용 디코더가 아니라 이곳에서 변환합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @returns Mirror state, defaulting to an uninitialized catalog when the row is absent.
 *   미러 상태입니다. 행이 없으면 미초기화 상태를 기본값으로 돌려줍니다.
 */
export async function readCatalogState(
  db: ISqliteExecutor,
): Promise<AssetCatalogState> {
  const rows = await db.query<{
    initialized: number | null;
    source_id: string | null;
    synced_at: number | null;
  }>("SELECT initialized, source_id, synced_at FROM asset_catalog_state WHERE singleton = 1");

  const row = rows[0];
  return {
    initialized: Number(row?.initialized ?? 0) === 1,
    sourceId: row?.source_id ?? null,
    syncedAt: row?.synced_at ?? null,
  };
}

/**
 * Reads one ordered slice of catalog rows under a prefix.
 *
 * The `ESCAPE '\'` clause is explicit because SQLite has no default LIKE escape
 * character, unlike PostgreSQL.
 * 접두사 아래 카탈로그 행의 정렬된 구간 하나를 읽습니다. SQLite에는 PostgreSQL과
 * 달리 기본 LIKE 이스케이프 문자가 없으므로 `ESCAPE '\'`를 명시합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param prefix - Key prefix to filter by; empty means the whole catalog.
 *   필터로 사용할 키 접두사입니다. 비어 있으면 카탈로그 전체입니다.
 * @param options - Requested offset and limit. 요청한 시작 위치와 개수입니다.
 * @returns The decoded page and its total. 디코딩된 페이지와 전체 개수입니다.
 */
export async function listCatalogPage(
  db: ISqliteExecutor,
  prefix: string,
  options: { offset: number; limit: number },
): Promise<AssetCatalogPage> {
  const normalizedPrefix = normalizeCatalogReadPrefix(prefix);
  const window = normalizeCatalogPageWindow(options);
  const pattern = `${escapeCatalogLikePrefix(normalizedPrefix)}%`;

  const totalRows = normalizedPrefix
    ? await db.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM asset_catalog WHERE asset_key LIKE ? ESCAPE '\\'",
        [pattern],
      )
    : await db.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM asset_catalog",
      );

  if (window.limit === 0) {
    return buildCatalogPage([], window.offset, Number(totalRows[0]?.count ?? 0));
  }

  const rows = normalizedPrefix
    ? await db.query<AssetCatalogRow>(
        "SELECT asset_key, size_bytes, etag, updated_at FROM asset_catalog WHERE asset_key LIKE ? ESCAPE '\\' ORDER BY asset_key ASC LIMIT ? OFFSET ?",
        [pattern, window.limit, window.offset],
      )
    : await db.query<AssetCatalogRow>(
        "SELECT asset_key, size_bytes, etag, updated_at FROM asset_catalog ORDER BY asset_key ASC LIMIT ? OFFSET ?",
        [window.limit, window.offset],
      );

  const entries: AssetCatalogEntry[] = rows.map(decodeCatalogEntry);
  return buildCatalogPage(entries, window.offset, Number(totalRows[0]?.count ?? 0));
}

/**
 * Counts catalog rows under a prefix without reading them.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param prefix - Key prefix to filter by; empty means the whole catalog.
 *   필터로 사용할 키 접두사입니다. 비어 있으면 카탈로그 전체입니다.
 * @returns Number of matching rows. 조건에 맞는 행 수입니다.
 */
export async function countCatalogRows(
  db: ISqliteExecutor,
  prefix = "",
): Promise<number> {
  const normalizedPrefix = normalizeCatalogReadPrefix(prefix);
  const rows = normalizedPrefix
    ? await db.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM asset_catalog WHERE asset_key LIKE ? ESCAPE '\\'",
        [`${escapeCatalogLikePrefix(normalizedPrefix)}%`],
      )
    : await db.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM asset_catalog",
      );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Reports catalog object count and total byte size.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @returns Aggregate totals. 집계 값입니다.
 */
export async function readCatalogStats(
  db: ISqliteExecutor,
): Promise<AssetCatalogStats> {
  const rows = await db.query<{
    total_objects: number;
    total_size: number | null;
  }>(
    "SELECT COUNT(*) AS total_objects, COALESCE(SUM(size_bytes), 0) AS total_size FROM asset_catalog",
  );
  const row = rows[0];
  return buildCatalogStats({
    total_objects: row?.total_objects ?? 0,
    total_size: row?.total_size ?? 0,
  });
}

/**
 * Writes catalog entries, overwriting rows with the same key.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param entries - Entries to write. 기록할 엔트리입니다.
 * @returns Number of written entries. 기록한 엔트리 수입니다.
 */
export async function upsertCatalogEntries(
  db: ISqliteExecutor,
  entries: readonly AssetCatalogInput[],
): Promise<number> {
  const normalized = normalizeCatalogEntries(entries);
  if (normalized.length === 0) return 0;

  await db.transaction(async (tx) => {
    await writeCatalogRows(tx, normalized);
  });
  return normalized.length;
}

/**
 * Deletes the given catalog keys.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param keys - Keys to delete. 삭제할 키입니다.
 * @returns Number of removed rows; duplicate keys count once.
 *   삭제한 행 수입니다. 중복 키는 한 번만 셉니다.
 */
export async function removeCatalogKeys(
  db: ISqliteExecutor,
  keys: readonly string[],
): Promise<number> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return 0;

  const placeholders = unique.map(() => "?").join(", ");
  const result = await db.execute(
    `DELETE FROM asset_catalog WHERE asset_key IN (${placeholders})`,
    unique,
  );
  return Number(result.changes ?? 0);
}

/**
 * Replaces every catalog row inside a non-empty prefix in one transaction.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param prefix - Non-empty prefix whose rows are replaced. 행을 교체할 비어 있지 않은 접두사입니다.
 * @param entries - Entries to write after the prefix is cleared.
 *   접두사 구간을 비운 뒤 기록할 엔트리입니다.
 * @returns Number of written entries. 기록한 엔트리 수입니다.
 * @throws RangeError when the prefix is empty. 접두사가 비어 있으면 발생합니다.
 */
export async function replaceCatalogPrefix(
  db: ISqliteExecutor,
  prefix: string,
  entries: readonly AssetCatalogInput[],
): Promise<number> {
  const writePrefix = requireCatalogWritePrefix(prefix);
  const normalized = normalizeCatalogEntries(entries);
  const pattern = `${escapeCatalogLikePrefix(writePrefix)}%`;

  await db.transaction(async (tx) => {
    await tx.execute(
      "DELETE FROM asset_catalog WHERE asset_key LIKE ? ESCAPE '\\'",
      [pattern],
    );
    await writeCatalogRows(tx, normalized);
  });
  return normalized.length;
}

/**
 * Replaces the whole catalog and records the mirror state.
 *
 * The state is cleared before the first write and restored after the last one,
 * so an interrupted mirror leaves `initialized = 0` instead of claiming a
 * complete catalog that is actually partial.
 * 상태를 첫 쓰기 전에 비우고 마지막 쓰기 뒤에 복원합니다. 미러링이 중단되면
 * 실제로는 일부만 기록된 카탈로그를 완전한 것으로 주장하지 않고
 * `initialized = 0`이 남습니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param entries - Entries that mirror the blob store. 블롭 저장소를 반영하는 엔트리입니다.
 * @param sourceId - Identity of the mirrored store; null when unknown.
 *   미러링한 저장소의 식별자입니다. 알 수 없으면 null입니다.
 * @returns Number of written entries. 기록한 엔트리 수입니다.
 */
export async function replaceAllCatalogEntries(
  db: ISqliteExecutor,
  entries: readonly AssetCatalogInput[],
  sourceId: string | null = null,
): Promise<number> {
  const normalized = normalizeCatalogEntries(entries);

  await db.execute(
    "UPDATE asset_catalog_state SET initialized = 0, source_id = NULL, synced_at = NULL WHERE singleton = 1",
  );
  await db.execute("DELETE FROM asset_catalog");

  for (let start = 0; start < normalized.length; start += SQL_BATCH_ROWS) {
    const batch = normalized.slice(start, start + SQL_BATCH_ROWS);
    await db.transaction(async (tx) => {
      await writeCatalogRows(tx, batch);
    });
  }

  await db.execute(
    "UPDATE asset_catalog_state SET initialized = 1, source_id = ?, synced_at = ? WHERE singleton = 1",
    [sourceId, Date.now()],
  );
  return normalized.length;
}

/**
 * Inserts one batch of catalog rows, updating the metadata of existing keys.
 *
 * Rows are inserted with a single multi-row statement per batch because the
 * SQLite adapters run one statement at a time anyway.
 * 한 배치의 카탈로그 행을 삽입하며, 같은 키의 기존 행은 메타데이터를 갱신합니다.
 * SQLite 어댑터는 어차피 문장을 하나씩 실행하므로 배치마다 다중 행 INSERT 한 번을
 * 사용합니다.
 *
 * @param tx - Transaction-scoped executor. 트랜잭션 범위 실행기입니다.
 * @param entries - Normalized entries of this batch. 이 배치의 정규화된 엔트리입니다.
 */
async function writeCatalogRows(
  tx: ISqliteExecutor,
  entries: readonly AssetCatalogInput[],
): Promise<void> {
  if (entries.length === 0) return;
  const updatedAt = Date.now();
  const values = entries
    .map(() => "(?, ?, ?, ?)")
    .join(", ");
  const params = entries.flatMap((entry) => [
    entry.key,
    entry.size ?? null,
    entry.etag ?? null,
    updatedAt,
  ]);

  await tx.execute(
    `INSERT INTO asset_catalog (asset_key, size_bytes, etag, updated_at) VALUES ${values}
     ON CONFLICT (asset_key) DO UPDATE SET
       size_bytes = excluded.size_bytes,
       etag = excluded.etag,
       updated_at = excluded.updated_at`,
    params,
  );
}
