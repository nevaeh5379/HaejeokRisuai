"use strict";

import { sql, type Kysely, type Transaction } from "kysely";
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
import type { SqliteDatabase } from "../kysely/type.ts";
import { chunkIds, safeInsertBatchRows } from "../kysely/schemaMetadata.ts";

type DbOrTrx = Kysely<SqliteDatabase> | Transaction<SqliteDatabase>;

/** Table and column names of the catalog. 카탈로그 테이블·컬럼 이름. */
const CATALOG_TABLE = "system.asset_catalog" as const;
const CATALOG_STATE_TABLE = "system.asset_catalog_state" as const;

/**
 * Reads the catalog mirror state.
 * 카탈로그 미러 상태를 읽는다.
 *
 * @param db - Kysely database or transaction handle. Kysely 데이터베이스 또는 트랜잭션 핸들.
 * @returns Mirror state; defaults to uninitialized when the singleton row is absent. 미러 상태(싱글턴 행이 없으면 미초기화 기본값).
 */
export async function readCatalogState(
  db: DbOrTrx,
): Promise<AssetCatalogState> {
  const row = await db
    .selectFrom(CATALOG_STATE_TABLE)
    .select(["initialized", "source_id", "synced_at"])
    .executeTakeFirst();

  return {
    initialized: row?.initialized === true,
    sourceId: row?.source_id ?? null,
    syncedAt: row?.synced_at ? row.synced_at.getTime() : null,
  };
}

/**
 * Reads one ordered slice of catalog rows under a prefix, counting the total in
 * the same query.
 * 접두사 아래 카탈로그 행의 정렬된 구간 하나를 읽고, 같은 쿼리에서 전체 개수도 함께 센다.
 *
 * @param db - Kysely database or transaction handle. Kysely 데이터베이스 또는 트랜잭션 핸들.
 * @param prefix - Key prefix to filter by; empty means the whole catalog. 필터 키 접두사(빈 문자열이면 전체).
 * @param options - Requested offset and limit. 시작 위치와 개수.
 * @returns Decoded page and total count. 디코딩된 페이지와 전체 개수.
 */
export async function listCatalogPage(
  db: DbOrTrx,
  prefix: string,
  options: { offset: number; limit: number },
): Promise<AssetCatalogPage> {
  const normalizedPrefix = normalizeCatalogReadPrefix(prefix);
  const window = normalizeCatalogPageWindow(options);
  const pattern = `${escapeCatalogLikePrefix(normalizedPrefix)}%`;

  const totalRow = await db
    .selectFrom(CATALOG_TABLE)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .$if(Boolean(normalizedPrefix), (qb) =>
      qb.where("asset_key", "like", pattern),
    )
    .executeTakeFirst();
  const rows = await db
    .selectFrom(CATALOG_TABLE)
    .select(["asset_key", "size_bytes", "etag", "updated_at"])
    .$if(Boolean(normalizedPrefix), (qb) =>
      qb.where("asset_key", "like", pattern),
    )
    .orderBy("asset_key", "asc")
    .offset(window.offset)
    .limit(window.limit)
    .execute();

  const entries: AssetCatalogEntry[] = rows.map(decodeCatalogEntry);
  return buildCatalogPage(entries, window.offset, Number(totalRow?.count ?? 0));
}

/**
 * Counts catalog rows under a prefix without reading them.
 * 행을 읽지 않고 접두사 아래 카탈로그 행 수를 센다.
 *
 * @param db - Kysely database or transaction handle. Kysely 데이터베이스 또는 트랜잭션 핸들.
 * @param prefix - Key prefix to filter by; empty means the whole catalog. 필터 키 접두사(빈 문자열이면 전체).
 * @returns Number of matching rows. 조건에 맞는 행 수.
 */
export async function countCatalogRows(
  db: DbOrTrx,
  prefix = "",
): Promise<number> {
  const normalizedPrefix = normalizeCatalogReadPrefix(prefix);
  const pattern = `${escapeCatalogLikePrefix(normalizedPrefix)}%`;

  if (!normalizedPrefix) {
    const row = await db
      .selectFrom(CATALOG_TABLE)
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  const row = await db
    .selectFrom(CATALOG_TABLE)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("asset_key", "like", pattern)
    .executeTakeFirst();
  return Number(row?.count ?? 0);
}

/**
 * Reports catalog object count and total byte size.
 * 카탈로그 객체 수와 전체 바이트 크기를 반환한다.
 *
 * @param db - Kysely database or transaction handle. Kysely 데이터베이스 또는 트랜잭션 핸들.
 * @returns Aggregate totals. 집계 값.
 */
export async function readCatalogStats(
  db: DbOrTrx,
): Promise<AssetCatalogStats> {
  const row = await db
    .selectFrom(CATALOG_TABLE)
    .select((eb) => eb.fn.countAll<string>().as("total_objects"))
    .select(() =>
      sql<number | string>`COALESCE(SUM(size_bytes), 0)`.as("total_size"),
    )
    .executeTakeFirst();
  return buildCatalogStats({
    total_objects: row?.total_objects ?? 0,
    total_size: row?.total_size ?? 0,
  });
}

/**
 * Writes catalog entries, overwriting rows with the same key.
 * 카탈로그 엔트리를 기록하며 같은 키 행은 덮어쓴다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param entries - Entries to write. 기록할 엔트리.
 * @returns Number of written entries. 기록한 엔트리 수.
 */
export async function upsertCatalogEntries(
  db: Kysely<SqliteDatabase>,
  entries: readonly AssetCatalogInput[],
): Promise<number> {
  const normalized = normalizeCatalogEntries(entries);
  if (normalized.length === 0) return 0;

  await db.transaction().execute(async (trx) => {
    await writeCatalogRows(trx, normalized);
  });
  return normalized.length;
}

/**
 * Deletes the given catalog keys.
 * 지정한 카탈로그 키를 삭제한다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param keys - Keys to delete. 삭제할 키.
 * @returns Number of removed rows; duplicate keys count once. 삭제된 행 수(중복 키는 1회 계산).
 */
export async function removeCatalogKeys(
  db: Kysely<SqliteDatabase>,
  keys: readonly string[],
): Promise<number> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return 0;

  let deleted = 0;
  for (const chunk of chunkIds(unique, "sqlite")) {
    const result = await db
      .deleteFrom(CATALOG_TABLE)
      .where("asset_key", "in", chunk)
      .executeTakeFirst();
    deleted += Number(result.numDeletedRows);
  }
  return deleted;
}

/**
 * Replaces every catalog row inside a non-empty prefix in one transaction.
 * 단일 트랜잭션에서 비어 있지 않은 접두사 아래 모든 카탈로그 행을 교체한다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param prefix - Non-empty prefix whose rows are replaced. 교체할 비어 있지 않은 접두사.
 * @param entries - Entries to write after clearing the prefix. 접두사를 비운 뒤 기록할 엔트리.
 * @returns Number of written entries. 기록한 엔트리 수.
 * @throws RangeError when the prefix is empty. 접두사가 비어 있으면 발생한다.
 */
export async function replaceCatalogPrefix(
  db: Kysely<SqliteDatabase>,
  prefix: string,
  entries: readonly AssetCatalogInput[],
): Promise<number> {
  const writePrefix = requireCatalogWritePrefix(prefix);
  const normalized = normalizeCatalogEntries(entries);
  const pattern = `${escapeCatalogLikePrefix(writePrefix)}%`;

  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom(CATALOG_TABLE)
      .where("asset_key", "like", pattern)
      .execute();
    await writeCatalogRows(trx, normalized);
  });
  return normalized.length;
}

/**
 * Replaces the whole catalog and records the mirror state.
 * Clears state before the first write and restores it after the last so an
 * interrupted mirror leaves `initialized = false`. Writes in batches to avoid
 * holding a pooled connection across one long transaction.
 * 전체 카탈로그를 교체하고 미러 상태를 기록한다. 첫 쓰기 전에 상태를 비우고 마지막 쓰기
 * 뒤에 복원해 중단 시 `initialized = false`가 남도록 한다. 커넥션 장기 점유를 피하기 위해
 * 배치 단위로 기록한다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param entries - Entries mirroring the blob store. 블롭 저장소를 반영하는 엔트리.
 * @param sourceId - Mirrored store identity, or `null` when unknown. 미러링된 저장소 식별자, 알 수 없으면 `null`.
 * @returns Number of written entries. 기록한 엔트리 수.
 */
export async function replaceAllCatalogEntries(
  db: Kysely<SqliteDatabase>,
  entries: readonly AssetCatalogInput[],
  sourceId: string | null = null,
): Promise<number> {
  const normalized = normalizeCatalogEntries(entries);

  await db
    .updateTable(CATALOG_STATE_TABLE)
    .set({ initialized: false, source_id: null, synced_at: null })
    .where("singleton", "=", true)
    .execute();
  await db.deleteFrom(CATALOG_TABLE).execute();

  for (let start = 0; start < normalized.length; start += SQL_BATCH_ROWS) {
    const batch = normalized.slice(start, start + SQL_BATCH_ROWS);
    await db.transaction().execute(async (trx) => {
      await writeCatalogRows(trx, batch);
    });
  }

  await db
    .updateTable(CATALOG_STATE_TABLE)
    .set({ initialized: true, source_id: sourceId, synced_at: new Date() })
    .where("singleton", "=", true)
    .execute();

  return normalized.length;
}

/**
 * Inserts one batch of catalog rows, updating metadata for existing keys.
 * 카탈로그 행 배치를 삽입하며 기존 키의 메타데이터는 갱신한다.
 *
 * @param trx - Open transaction. 활성 트랜잭션.
 * @param entries - Normalized entries of this batch. 이 배치의 정규화된 엔트리.
 */
async function writeCatalogRows(
  trx: Transaction<SqliteDatabase>,
  entries: readonly AssetCatalogInput[],
): Promise<void> {
  if (entries.length === 0) return;
  const updatedAt = new Date();
  const batchSize = safeInsertBatchRows("sqlite", 4);

  for (let start = 0; start < entries.length; start += batchSize) {
    const chunk = entries.slice(start, start + batchSize);
    await trx
      .insertInto(CATALOG_TABLE)
      .values(
        chunk.map((entry) => ({
          asset_key: entry.key,
          size_bytes: entry.size ?? null,
          etag: entry.etag ?? null,
          updated_at: updatedAt,
        })),
      )
      .onConflict((oc) =>
        oc.column("asset_key").doUpdateSet((eb) => ({
          size_bytes: eb.ref("excluded.size_bytes"),
          etag: eb.ref("excluded.etag"),
          updated_at: eb.ref("excluded.updated_at"),
        })),
      )
      .execute();
  }
}
