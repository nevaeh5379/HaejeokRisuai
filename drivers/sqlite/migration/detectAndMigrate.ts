import type { Kysely } from "kysely";
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import type { SqliteWriteBatchController } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import { SQLITE_SCHEMA_SQL } from "../schemaSql.ts";
import { migrateFromLegacyV3 } from "./fromLegacyV3.ts";
import { migrateFromSqliteV1 } from "./fromSqliteV1.ts";

const tableNameRowSchema = z.object({ name: z.string() });
const currentMetaRowSchema = z.object({
  schema_version: z.number(),
  schema_layout: z.string(),
});
const v1MetaRowSchema = z.object({
  schema_layout: z.string(),
});

/**
 * Ensures an existing `system__storage_meta` database matches the supported
 * `relational-schema-v3` (`schema_version = 4`) metadata.
 * 기존 `system__storage_meta` 데이터베이스가 지원하는
 * `relational-schema-v3`(`schema_version = 4`) 메타데이터와 일치하는지 검증한다.
 *
 * @param executor - Raw SQLite executor. 원시 SQLite 실행기.
 */
async function verifyCurrentSchema(executor: ISqliteExecutor): Promise<void> {
  await executor.execBatch(SQLITE_SCHEMA_SQL);
  const metaRows = await queryRows(
    executor,
    currentMetaRowSchema,
    "SELECT schema_version, schema_layout FROM system__storage_meta WHERE singleton = 1",
  );
  const meta = metaRows.at(0);
  if (
    !meta ||
    meta.schema_version !== 4 ||
    meta.schema_layout !== "relational-schema-v3"
  ) {
    throw new Error(
      `Unsupported SQLite schema metadata: version=${String(meta?.schema_version)}, layout=${String(meta?.schema_layout)}`,
    );
  }
}

/**
 * Validates that a legacy `storage_meta` database uses `sqlite-relational-v1`
 * and migrates it in place.
 * 레거시 `storage_meta` 데이터베이스가 `sqlite-relational-v1`인지 검증하고
 * 제자리 마이그레이션을 수행한다.
 *
 * @param executor - Raw SQLite executor. 원시 SQLite 실행기.
 * @param db - Kysely database handle bound to the SQLite executor. SQLite 실행기에 연결된 Kysely 데이터베이스 핸들.
 * @param batchController - Controller coalescing bulk migration writes. 대량 마이그레이션 쓰기를 병합하는 컨트롤러.
 */
async function verifyAndMigrateSqliteV1(
  executor: ISqliteExecutor,
  db: Kysely<SqliteDatabase>,
  batchController: SqliteWriteBatchController,
): Promise<void> {
  const metaRows = await queryRows(
    executor,
    v1MetaRowSchema,
    "SELECT schema_layout FROM storage_meta WHERE singleton = 1",
  );
  const meta = metaRows.at(0);
  if (!meta || meta.schema_layout !== "sqlite-relational-v1") {
    throw new Error(
      `Unsupported legacy SQLite schema layout: ${String(meta?.schema_layout)}`,
    );
  }
  await migrateFromSqliteV1(executor, db, batchController);
}

/**
 * Detects the existing SQLite database layout and either initializes a fresh
 * `relational-schema-v3` (`schema_version = 4`) schema, verifies an up-to-date
 * database, or atomically migrates legacy `packages/storage-sqlite` /
 * `sqlite-relational-v1` databases in place.
 * 기존 SQLite 데이터베이스 레이아웃을 판별하여 신규 `relational-schema-v3`(`schema_version = 4`)
 * 스키마를 초기화하거나, 최신 스키마를 검증하거나, 레거시 `packages/storage-sqlite` 또는
 * `sqlite-relational-v1` 데이터베이스를 원자적으로 제자리 마이그레이션한다.
 *
 * @param executor - Raw SQLite executor. 원시 SQLite 실행기.
 * @param db - Kysely database handle bound to the SQLite executor. SQLite 실행기에 연결된 Kysely 데이터베이스 핸들.
 * @param batchController - Controller coalescing bulk migration writes. 대량 마이그레이션 쓰기를 병합하는 컨트롤러.
 */
export async function detectAndMigrateSqliteSchema(
  executor: ISqliteExecutor,
  db: Kysely<SqliteDatabase>,
  batchController: SqliteWriteBatchController,
): Promise<void> {
  const tables = await queryRows(
    executor,
    tableNameRowSchema,
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  );
  const tableNames = new Set(tables.map((row) => row.name));

  if (tableNames.has("system__storage_meta")) {
    await verifyCurrentSchema(executor);
    return;
  }

  if (tableNames.has("system_storage_meta")) {
    await migrateFromLegacyV3(executor, db, batchController);
    return;
  }

  if (tableNames.has("storage_meta")) {
    await verifyAndMigrateSqliteV1(executor, db, batchController);
    return;
  }

  await executor.execBatch(SQLITE_SCHEMA_SQL);
}
