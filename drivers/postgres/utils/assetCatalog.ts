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
import type { PostgresDatabase } from "../type.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

/** Table and column names of the catalog, kept in one place for both statements. */
const CATALOG_TABLE = "system.asset_catalog" as const;
const CATALOG_STATE_TABLE = "system.asset_catalog_state" as const;

/**
 * Reads the catalog mirror state.
 *
 * @param db - Kysely database or transaction handle. Kysely 데이터베이스 또는 트랜잭션 핸들입니다.
 * @returns Mirror state, defaulting to an uninitialized catalog when the singleton row is absent.
 *   미러 상태입니다. 싱글턴 행이 없으면 미초기화 상태를 기본값으로 돌려줍니다.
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
 * Reads one ordered slice of catalog rows under a prefix.
 *
 * The total is counted in the same round trip so a caller never has to issue a
 * second query to decide whether more rows exist.
 * 접두사 아래 카탈로그 행의 정렬된 구간 하나를 읽습니다. 전체 개수를 같은 왕복에서
 * 함께 세므로, 호출자가 다음 페이지 여부를 판단하려고 쿼리를 한 번 더 보내지 않아도
 * 됩니다.
 *
 * @param db - Kysely database or transaction handle. Kysely 데이터베이스 또는 트랜잭션 핸들입니다.
 * @param prefix - Key prefix to filter by; empty means the whole catalog.
 *   필터로 사용할 키 접두사입니다. 비어 있으면 카탈로그 전체입니다.
 * @param options - Requested offset and limit. 요청한 시작 위치와 개수입니다.
 * @returns The decoded page and its total. 디코딩된 페이지와 전체 개수입니다.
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
 *
 * @param db - Kysely database or transaction handle. Kysely 데이터베이스 또는 트랜잭션 핸들입니다.
 * @param prefix - Key prefix to filter by; empty means the whole catalog.
 *   필터로 사용할 키 접두사입니다. 비어 있으면 카탈로그 전체입니다.
 * @returns Number of matching rows. 조건에 맞는 행 수입니다.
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
 *
 * @param db - Kysely database or transaction handle. Kysely 데이터베이스 또는 트랜잭션 핸들입니다.
 * @returns Aggregate totals. 집계 값입니다.
 */
export async function readCatalogStats(
  db: DbOrTrx,
): Promise<AssetCatalogStats> {
  const row = await db
    .selectFrom(CATALOG_TABLE)
    .select((eb) => eb.fn.countAll<string>().as("total_objects"))
    .select(() =>
      sql<string>`COALESCE(SUM(size_bytes), 0)::text`.as("total_size"),
    )
    .executeTakeFirst();
  return buildCatalogStats({
    total_objects: row?.total_objects ?? 0,
    total_size: row?.total_size ?? 0,
  });
}

/**
 * Writes catalog entries, overwriting rows with the same key.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param entries - Entries to write. 기록할 엔트리입니다.
 * @returns Number of written entries. 기록한 엔트리 수입니다.
 */
export async function upsertCatalogEntries(
  db: Kysely<PostgresDatabase>,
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
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param keys - Keys to delete. 삭제할 키입니다.
 * @returns Number of removed rows; duplicate keys count once.
 *   삭제한 행 수입니다. 중복 키는 한 번만 셉니다.
 */
export async function removeCatalogKeys(
  db: Kysely<PostgresDatabase>,
  keys: readonly string[],
): Promise<number> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return 0;

  const result = await db
    .deleteFrom(CATALOG_TABLE)
    .where("asset_key", "in", unique)
    .executeTakeFirst();
  return Number(result?.numDeletedRows ?? 0);
}

/**
 * Replaces every catalog row inside a non-empty prefix in one transaction.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param prefix - Non-empty prefix whose rows are replaced. 행을 교체할 비어 있지 않은 접두사입니다.
 * @param entries - Entries to write after the prefix is cleared.
 *   접두사 구간을 비운 뒤 기록할 엔트리입니다.
 * @returns Number of written entries. 기록한 엔트리 수입니다.
 * @throws RangeError when the prefix is empty. 접두사가 비어 있으면 발생합니다.
 */
export async function replaceCatalogPrefix(
  db: Kysely<PostgresDatabase>,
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
 *
 * The state is cleared before the first write and restored after the last one,
 * so an interrupted mirror leaves `initialized = false` instead of claiming a
 * complete catalog that is actually partial.
 * 상태를 첫 쓰기 전에 비우고 마지막 쓰기 뒤에 복원합니다. 미러링이 중단되면
 * 실제로는 일부만 기록된 카탈로그를 완전한 것으로 주장하지 않고
 * `initialized = false`가 남습니다.
 *
 * Rows are written in batches rather than inside one long transaction, so a
 * bucket with tens of thousands of objects does not hold a pooled connection
 * for the whole mirror.
 * 행은 하나의 긴 트랜잭션이 아니라 배치 단위로 기록되므로, 객체가 수만 개인
 * 버킷을 미러링할 때 커넥션 풀을 오래 점유하지 않습니다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param entries - Entries that mirror the blob store. 블롭 저장소를 반영하는 엔트리입니다.
 * @param sourceId - Identity of the mirrored store; null when unknown.
 *   미러링한 저장소의 식별자입니다. 알 수 없으면 null입니다.
 * @returns Number of written entries. 기록한 엔트리 수입니다.
 */
export async function replaceAllCatalogEntries(
  db: Kysely<PostgresDatabase>,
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
 * Inserts one batch of catalog rows, updating the metadata of existing keys.
 *
 * @param trx - Open transaction. 열린 트랜잭션입니다.
 * @param entries - Normalized entries of this batch. 이 배치의 정규화된 엔트리입니다.
 */
async function writeCatalogRows(
  trx: Transaction<PostgresDatabase>,
  entries: readonly AssetCatalogInput[],
): Promise<void> {
  if (entries.length === 0) return;
  const updatedAt = new Date();
  const batchSize = 1000;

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
