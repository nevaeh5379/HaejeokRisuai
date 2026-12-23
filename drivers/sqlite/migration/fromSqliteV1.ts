import type { Kysely, Transaction } from "kysely";
import {
  recomputeSqliteLastMessageTime,
  setSqliteWriteGuard,
  type SqliteWriteBatchController,
} from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import { SQLITE_SCHEMA_SQL } from "../schemaSql.ts";
import {
  migrateSqliteV1AuxiliarySystemTables,
  migrateSqliteV1BotPresets,
  migrateSqliteV1ColdArchives,
  migrateSqliteV1Modules,
  migrateSqliteV1Plugins,
  migrateSqliteV1Settings,
} from "./fromSqliteV1Catalog.ts";
import {
  migrateSqliteV1Characters,
  migrateSqliteV1Chats,
  migrateSqliteV1Messages,
} from "./fromSqliteV1Conversations.ts";
import {
  copyLegacyMeta,
  dropLegacyTables,
  loadExistingTables,
  migrateBranches,
  resetPartialNewSchemaTables,
  type SqliteMigrationProgress,
  type SqliteMigrationProgressCallback,
} from "./migrationHelpers.ts";

const LEGACY_V1_DROP_ORDER = [
  "audit_log",
  "revisions",
  "message_branch_links",
  "chat_active_branches",
  "chat_branches",
  "messages",
  "chats",
  "character_tags",
  "characters",
  "plugin_scripts",
  "plugins",
  "modules",
  "bot_presets",
  "settings",
  "plugin_custom_storage",
  "global_author_notes",
  "global_author_note_settings",
  "cold_messages",
  "cold_archives",
  "asset_catalog",
  "asset_catalog_state",
  "restore_records",
  "restore_queue",
  "storage_meta",
] as const;

/**
 * Emits a migration stage label for `sqlite-relational-v1` migration.
 * `sqlite-relational-v1` 마이그레이션의 단계 진행 메시지를 전달한다.
 *
 * @param onProgress - Optional progress callback. 선택적 진행률 콜백.
 * @param stage - Current migration stage identifier. 현재 마이그레이션 단계 식별자.
 * @param label - Human-readable stage description. 사용자 표시용 단계 설명.
 */
function reportStage(
  onProgress: SqliteMigrationProgressCallback | undefined,
  stage: SqliteMigrationProgress["stage"],
  label: string,
): void {
  onProgress?.({
    stage,
    message: `Migrating Database (Do not close): ${label}...`,
  });
}

/**
 * Migrates `sqlite-relational-v1` catalog tables inside the active transaction.
 * 활성 트랜잭션 안에서 `sqlite-relational-v1` 카탈로그 테이블들을 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 * @param onProgress - Optional progress callback. 선택적 진행률 콜백.
 */
async function migrateSqliteV1CatalogDomains(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<void> {
  reportStage(onProgress, "settings", "Settings");
  await migrateSqliteV1Settings(trx, existingTables);
  reportStage(onProgress, "presets", "Presets");
  await migrateSqliteV1BotPresets(trx, existingTables);
  reportStage(onProgress, "modules", "Modules");
  await migrateSqliteV1Modules(trx, existingTables);
  reportStage(onProgress, "plugins", "Plugins");
  await migrateSqliteV1Plugins(trx, existingTables);
  reportStage(onProgress, "auxiliary", "System data");
  await migrateSqliteV1AuxiliarySystemTables(trx, existingTables);
}

/**
 * Executes the transactional `sqlite-relational-v1` migration body.
 * `sqlite-relational-v1` 마이그레이션 본문을 트랜잭션 안에서 실행한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param batchController - Transactional batch controller. 트랜잭션 배치 컨트롤러.
 * @param onProgress - Optional progress callback. 선택적 진행률 콜백.
 */
async function runSqliteV1MigrationTransaction(
  trx: Transaction<SqliteDatabase>,
  batchController: SqliteWriteBatchController,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<void> {
  await resetPartialNewSchemaTables(trx);
  await batchController.execBatchInTransaction(SQLITE_SCHEMA_SQL);

  const existingTables = await loadExistingTables(trx);
  await setSqliteWriteGuard(trx, "last_message_time", true);
  await migrateSqliteV1CatalogDomains(trx, existingTables, onProgress);

  const migratedCharacterIds = await migrateSqliteV1Characters(
    trx,
    existingTables,
    onProgress,
  );
  const migratedChatIds = await migrateSqliteV1Chats(
    trx,
    existingTables,
    migratedCharacterIds,
    onProgress,
  );
  const affectedChatIds = await migrateSqliteV1Messages(
    trx,
    existingTables,
    migratedChatIds,
    onProgress,
  );

  reportStage(onProgress, "branches", "Branches");
  await migrateBranches(trx, existingTables, migratedChatIds);
  reportStage(onProgress, "cold-archives", "Cold archives");
  await migrateSqliteV1ColdArchives(trx, existingTables);
  reportStage(onProgress, "finalizing", "Finalizing");
  await copyLegacyMeta(trx, "storage_meta");

  await recomputeSqliteLastMessageTime(trx, affectedChatIds);
  await setSqliteWriteGuard(trx, "last_message_time", false);
  await dropLegacyTables(trx, existingTables, LEGACY_V1_DROP_ORDER);
}

/**
 * Stream-migrates a `sqlite-relational-v1` database into the double-underscore
 * `relational-schema-v3` (`schema_version = 4`) layout inside a single atomic
 * transaction (including DDL creation and legacy table cleanup).
 * `sqlite-relational-v1` 데이터베이스를 DDL 생성과 레거시 테이블 정리를 포함한 단일
 * 원자적 트랜잭션 안에서 이중 밑줄 `relational-schema-v3`(`schema_version = 4`)
 * 레이아웃으로 스트리밍 마이그레이션한다.
 *
 * @param db - Kysely database handle bound to the SQLite executor. SQLite 실행기에 연결된 Kysely 데이터베이스 핸들.
 * @param batchController - Controller coalescing non-returning writes inside the migration transaction. 마이그레이션 트랜잭션의 쓰기를 병합하는 컨트롤러.
 * @param onProgress - Optional migration progress callback. 선택적 마이그레이션 진행률 콜백.
 */
export async function migrateFromSqliteV1(
  db: Kysely<SqliteDatabase>,
  batchController: SqliteWriteBatchController,
  onProgress?: SqliteMigrationProgressCallback,
): Promise<void> {
  reportStage(onProgress, "preparing", "Preparing schema");
  await batchController.withBatchedWrites(async () => {
    await db
      .transaction()
      .execute((trx) =>
        runSqliteV1MigrationTransaction(trx, batchController, onProgress),
      );
  });
}
