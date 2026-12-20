import { alertConfirm, alertError, alertNormal } from "../gui/alert";
import * as m from "src/paraglide/messages";
import { LoadingStatusState } from "../core/stores.svelte";
import {
  checkAndMigrateLegacyDatabase,
  migrateLegacyDatabase,
} from "../storage/database/migration";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

/**
 * If a legacy aggregate database exists, offers the user to migrate it into
 * the SQL backend. Returns `true` only when migration ran and succeeded so the
 * caller can avoid redundant startup reloads when nothing changed.
 *
 * 레거시 통합 데이터베이스가 존재하면 사용자에게 SQL 백엔드로의 마이그레이션을
 * 제안합니다. 실제 마이그레이션이 실행되어 성공한 경우에만 `true`를 반환하므로
 * 호출자가 불필요한 초기 데이터 재로드를 생략할 수 있습니다.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스입니다.
 * @returns `true` if legacy data was migrated into SQL storage, otherwise `false`. 레거시 데이터가 SQL 저장소로 마이그레이션되면 `true`, 아니면 `false`입니다.
 */
export async function migrateLegacyDataIfNeeded(
  storage: ISqlStorage,
): Promise<boolean> {
  LoadingStatusState.text = "Checking for Legacy Data...";
  const legacyDb = await checkAndMigrateLegacyDatabase(storage);
  if (!legacyDb) return false;

  const shouldMigrate = await alertConfirm(m.migrateLocalToSqlPrompt());
  if (!shouldMigrate) return false;

  LoadingStatusState.text = "Migrating Local Data to SQL...";
  const success = await migrateLegacyDatabase(storage, legacyDb, (status) => {
    LoadingStatusState.text = status;
  });
  if (success) {
    alertNormal(m.migrateLocalToSqlSuccess());
  } else {
    void alertError("Migration failed. Your legacy data is preserved.");
  }
  return success;
}
