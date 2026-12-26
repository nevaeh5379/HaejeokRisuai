import { getLogger } from "@logtape/logtape";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { toLegacyPlugin } from "../../legacyObjects";

const logger = getLogger(["haejeok", "plugin", "api"]);

/**
 * Loads all installed plugins and their scripts atomically from SQL storage
 * without triggering a full database snapshot.
 * 전체 데이터베이스 스냅샷을 내보내지 않고 SQL 저장소에서 설치된 플러그인과
 * 스크립트를 단일 트랜잭션으로 원자적으로 로드한다.
 *
 * @returns Legacy plugin records with consistent metadata and script pairs.
 *   메타데이터와 스크립트 쌍이 일관된 레거시 플러그인 레코드 목록.
 */
export async function loadPluginRecords(): Promise<RisuPlugin[]> {
  logger.debug("loading plugin records");
  const storage = await getSqlStorage();
  const entries = await storage.plugin.loadAllWithScripts();
  return entries.map(({ metadata, script }) => toLegacyPlugin(metadata, script));
}
