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
  migrateLegacyV3AuxiliarySystemTables,
  migrateLegacyV3BotPresets,
  migrateLegacyV3ColdArchives,
  migrateLegacyV3Modules,
  migrateLegacyV3Plugins,
  migrateLegacyV3Settings,
} from "./fromLegacyV3Catalog.ts";
import {
  migrateLegacyV3Characters,
  migrateLegacyV3Chats,
  migrateLegacyV3Messages,
} from "./fromLegacyV3Conversations.ts";
import {
  copyLegacyMeta,
  dropLegacyTables,
  loadExistingTables,
  migrateBranches,
} from "./migrationHelpers.ts";

const LEGACY_V3_DROP_ORDER = [
  "message_extension_nodes",
  "message_branch_links",
  "chat_active_branches",
  "chat_branches",
  "messages",
  "chat_extension_nodes",
  "chats",
  "character_extension_nodes",
  "character_tags",
  "characters",
  "plugin_extension_nodes",
  "plugin_scripts",
  "plugin_records",
  "module_extension_nodes",
  "module_records",
  "setting_extension_nodes",
  "system_settings",
  "bot_presets",
  "system_revisions",
  "system_write_guards",
  "system_storage_meta",
  "cold_extension_nodes",
  "cold_archives",
  "plugin_custom_storage",
  "global_author_notes",
  "global_author_note_settings",
] as const;

/**
 * Stream-migrates a legacy `packages/storage-sqlite` (`relational-schema-v3`,
 * `schema_version = 3`) database into the double-underscore `relational-schema-v3`
 * (`schema_version = 4`) layout inside a single atomic transaction, then drops
 * legacy tables cleanly.
 * 레거시 `packages/storage-sqlite`(`relational-schema-v3`, `schema_version = 3`) 데이터베이스를
 * 단일 원자적 트랜잭션 안에서 이중 밑줄 `relational-schema-v3`(`schema_version = 4`) 레이아웃으로
 * 스트리밍 마이그레이션한 뒤 레거시 테이블을 안전하게 삭제한다.
 *
 * @param executor - Raw SQLite executor used for DDL script creation. DDL 스크립트 생성에 사용할 원시 SQLite 실행기.
 * @param db - Kysely database handle bound to the SQLite executor. SQLite 실행기에 연결된 Kysely 데이터베이스 핸들.
 * @param batchController - Controller coalescing non-returning writes inside the migration transaction. 마이그레이션 트랜잭션의 쓰기를 병합하는 컨트롤러.
 */
export async function migrateFromLegacyV3(
  executor: ISqliteExecutor,
  db: Kysely<SqliteDatabase>,
  batchController: SqliteWriteBatchController,
): Promise<void> {
  await executor.execBatch(SQLITE_SCHEMA_SQL);

  await batchController.withBatchedWrites(async () => {
    await db.transaction().execute(async (trx) => {
      const existingTables = await loadExistingTables(trx);
      await setSqliteWriteGuard(trx, "last_message_time", true);

      await migrateLegacyV3Settings(trx, existingTables);
      await migrateLegacyV3BotPresets(trx, existingTables);
      await migrateLegacyV3Modules(trx, existingTables);
      await migrateLegacyV3Plugins(trx, existingTables);
      await migrateLegacyV3AuxiliarySystemTables(trx, existingTables);

      const migratedCharacterIds = await migrateLegacyV3Characters(
        trx,
        existingTables,
      );
      const migratedChatIds = await migrateLegacyV3Chats(
        trx,
        existingTables,
        migratedCharacterIds,
      );
      const affectedChatIds = await migrateLegacyV3Messages(
        trx,
        existingTables,
        migratedChatIds,
      );
      await migrateBranches(trx, existingTables, migratedChatIds);
      await migrateLegacyV3ColdArchives(trx, existingTables);
      await copyLegacyMeta(trx, "system_storage_meta");

      await recomputeSqliteLastMessageTime(trx, affectedChatIds);
      await setSqliteWriteGuard(trx, "last_message_time", false);
      await dropLegacyTables(trx, existingTables, LEGACY_V3_DROP_ORDER);
    });
  });
}
