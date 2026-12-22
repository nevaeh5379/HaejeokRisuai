import type { Kysely } from "kysely";
import type { ISqliteExecutor } from "../adapters/executor.ts";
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
 * Stream-migrates a `sqlite-relational-v1` database into the double-underscore
 * `relational-schema-v3` (`schema_version = 4`) layout inside a single atomic
 * transaction, then drops legacy tables cleanly.
 * `sqlite-relational-v1` 데이터베이스를 단일 원자적 트랜잭션 안에서 이중 밑줄
 * `relational-schema-v3`(`schema_version = 4`) 레이아웃으로 스트리밍 마이그레이션한 뒤
 * 레거시 테이블을 안전하게 삭제한다.
 *
 * @param executor - Raw SQLite executor used for DDL script creation. DDL 스크립트 생성에 사용할 원시 SQLite 실행기.
 * @param db - Kysely database handle bound to the SQLite executor. SQLite 실행기에 연결된 Kysely 데이터베이스 핸들.
 * @param batchController - Controller coalescing non-returning writes inside the migration transaction. 마이그레이션 트랜잭션의 쓰기를 병합하는 컨트롤러.
 */
export async function migrateFromSqliteV1(
  executor: ISqliteExecutor,
  db: Kysely<SqliteDatabase>,
  batchController: SqliteWriteBatchController,
): Promise<void> {
  await executor.execBatch(SQLITE_SCHEMA_SQL);

  await batchController.withBatchedWrites(async () => {
    await db.transaction().execute(async (trx) => {
      const existingTables = await loadExistingTables(trx);
      await setSqliteWriteGuard(trx, "last_message_time", true);

      await migrateSqliteV1Settings(trx, existingTables);
      await migrateSqliteV1BotPresets(trx, existingTables);
      await migrateSqliteV1Modules(trx, existingTables);
      await migrateSqliteV1Plugins(trx, existingTables);
      await migrateSqliteV1AuxiliarySystemTables(trx, existingTables);

      const migratedCharacterIds = await migrateSqliteV1Characters(
        trx,
        existingTables,
      );
      const migratedChatIds = await migrateSqliteV1Chats(
        trx,
        existingTables,
        migratedCharacterIds,
      );
      const affectedChatIds = await migrateSqliteV1Messages(
        trx,
        existingTables,
        migratedChatIds,
      );
      await migrateBranches(trx, existingTables, migratedChatIds);
      await migrateSqliteV1ColdArchives(trx, existingTables);
      await copyLegacyMeta(trx, "storage_meta");

      await recomputeSqliteLastMessageTime(trx, affectedChatIds);
      await setSqliteWriteGuard(trx, "last_message_time", false);
      await dropLegacyTables(trx, existingTables, LEGACY_V1_DROP_ORDER);
    });
  });
}
