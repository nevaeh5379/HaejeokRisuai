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
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import { countRowSchema } from "./rowSchemas.ts";

const catalogStateRowSchema = z.object({
  initialized: z.number().nullable(),
  source_id: z.string().nullable(),
  synced_at: z.number().nullable(),
});

const sqliteAssetCatalogRowSchema = z.object({
  asset_key: z.string(),
  size_bytes: z.union([z.number(), z.string()]).nullable(),
  etag: z.string().nullable(),
  updated_at: z.union([z.number(), z.string()]).nullable(),
});

const catalogStatsRowSchema = z.object({
  total_objects: z.number(),
  total_size: z.number().nullable(),
});

/**
 * Reads the catalog mirror state (SQLite stores `synced_at` as integer milliseconds).
 * 카탈로그 미러 상태를 읽는다(SQLite는 `synced_at`을 정수 밀리초로 저장한다).
 */
export async function readCatalogState(
  db: ISqliteExecutor,
): Promise<AssetCatalogState> {
  const rows = await queryRows(
    db,
    catalogStateRowSchema,
    "SELECT initialized, source_id, synced_at FROM asset_catalog_state WHERE singleton = 1",
  );

  const row = rows[0];
  return {
    initialized: Number(row.initialized ?? 0) === 1,
    sourceId: row.source_id ?? null,
    syncedAt: row.synced_at ?? null,
  };
}

/**
 * Reads one ordered slice of catalog rows under a prefix (`ESCAPE '\'` is explicit for SQLite).
 * 접두사 아래 카탈로그 행의 정렬된 구간을 읽는다(SQLite용으로 `ESCAPE '\'`를 명시한다).
 *
 * @param prefix - Key prefix; empty matches the whole catalog. 키 접두사(빈 문자열이면 전체).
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
    ? await queryRows(
        db,
        countRowSchema,
        "SELECT COUNT(*) AS count FROM asset_catalog WHERE asset_key LIKE ? ESCAPE '\\'",
        [pattern],
      )
    : await queryRows(
        db,
        countRowSchema,
        "SELECT COUNT(*) AS count FROM asset_catalog",
      );

  if (window.limit === 0) {
    return buildCatalogPage([], window.offset, Number(totalRows[0].count));
  }

  const rows = normalizedPrefix
    ? await queryRows(
        db,
        sqliteAssetCatalogRowSchema,
        "SELECT asset_key, size_bytes, etag, updated_at FROM asset_catalog WHERE asset_key LIKE ? ESCAPE '\\' ORDER BY asset_key ASC LIMIT ? OFFSET ?",
        [pattern, window.limit, window.offset],
      )
    : await queryRows(
        db,
        sqliteAssetCatalogRowSchema,
        "SELECT asset_key, size_bytes, etag, updated_at FROM asset_catalog ORDER BY asset_key ASC LIMIT ? OFFSET ?",
        [window.limit, window.offset],
      );

  const entries: AssetCatalogEntry[] = rows.map((row) =>
    decodeCatalogEntry({
      asset_key: row.asset_key,
      size_bytes: row.size_bytes,
      etag: row.etag,
      updated_at:
        typeof row.updated_at === "number"
          ? new Date(row.updated_at)
          : row.updated_at,
    }),
  );
  return buildCatalogPage(entries, window.offset, Number(totalRows[0].count));
}

/**
 * Counts catalog rows under a prefix without reading them.
 * 행을 읽지 않고 접두사 아래 카탈로그 행 수를 센다.
 */
export async function countCatalogRows(
  db: ISqliteExecutor,
  prefix = "",
): Promise<number> {
  const normalizedPrefix = normalizeCatalogReadPrefix(prefix);
  const rows = normalizedPrefix
    ? await queryRows(
        db,
        countRowSchema,
        "SELECT COUNT(*) AS count FROM asset_catalog WHERE asset_key LIKE ? ESCAPE '\\'",
        [`${escapeCatalogLikePrefix(normalizedPrefix)}%`],
      )
    : await queryRows(
        db,
        countRowSchema,
        "SELECT COUNT(*) AS count FROM asset_catalog",
      );
  return Number(rows[0].count);
}

/**
 * Reports catalog object count and total byte size.
 * 카탈로그 객체 수와 전체 바이트 크기를 반환한다.
 */
export async function readCatalogStats(
  db: ISqliteExecutor,
): Promise<AssetCatalogStats> {
  const rows = await queryRows(
    db,
    catalogStatsRowSchema,
    "SELECT COUNT(*) AS total_objects, COALESCE(SUM(size_bytes), 0) AS total_size FROM asset_catalog",
  );
  const row = rows[0];
  return buildCatalogStats({
    total_objects: row.total_objects,
    total_size: row.total_size ?? 0,
  });
}

/**
 * Writes catalog entries, overwriting rows with the same key.
 * 카탈로그 엔트리를 기록하며 같은 키의 행은 덮어쓴다.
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
 * Deletes the given catalog keys, returning the number of removed rows.
 * 지정한 카탈로그 키를 삭제하고 삭제된 행 수를 반환한다.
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
  return Number(result.changes);
}

/**
 * Replaces every catalog row inside a non-empty prefix in one transaction.
 * 단일 트랜잭션에서 비어 있지 않은 접두사 아래 카탈로그 행을 모두 교체한다.
 *
 * @throws RangeError when `prefix` is empty. `prefix`가 비어 있으면 발생한다.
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
 * Replaces the whole catalog and updates mirror state.
 * Clears `initialized` before writing so an interrupted mirror never claims completion.
 * 카탈로그 전체를 교체하고 미러 상태를 갱신한다.
 * 쓰기 전에 `initialized`를 비워 중단된 미러링이 완료 상태로 남지 않게 한다.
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
 * Inserts one batch of catalog rows with a multi-row upsert statement.
 * 다중 행 upsert 문으로 카탈로그 행 배치를 삽입한다.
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
