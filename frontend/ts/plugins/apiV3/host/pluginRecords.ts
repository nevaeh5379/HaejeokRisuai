import { getLogger } from "@logtape/logtape";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { storageVersion } from "src/ts/storage/sql/storageEvents.svelte";
import { toLegacyPlugin } from "../../legacyObjects";

const logger = getLogger(["haejeok", "plugin", "api"]);
const MAX_PLUGIN_LOAD_ATTEMPTS = 5;

/**
 * Builds a legacy plugin record, re-reading metadata if a concurrent write occurred.
 * 동시 쓰기가 발생한 경우 메타데이터를 다시 읽어 일관된 레거시 플러그인 레코드를 생성한다.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @param plugin - Initially loaded plugin metadata. 처음 로드한 플러그인 메타데이터.
 * @param version - Plugin storage version before script load. 스크립트 로드 전 플러그인 저장소 버전.
 * @param script - Loaded plugin script text. 로드된 플러그인 스크립트 텍스트.
 * @returns Consistent legacy plugin record, or null if deleted or modified again.
 *   일관된 레거시 플러그인 레코드, 또는 삭제되었거나 다시 변경된 경우 null.
 */
async function buildVerifiedPluginRecord(
  storage: ISqlStorage,
  plugin: PluginMetadata,
  version: number,
  script: string,
): Promise<RisuPlugin | null> {
  if (storageVersion.plugin === version) return toLegacyPlugin(plugin, script);
  const afterScript = storageVersion.plugin;
  const latest = await storage.plugin.load(plugin.id);
  return latest && storageVersion.plugin === afterScript
    ? toLegacyPlugin(latest, script)
    : null;
}

/**
 * Loads all installed plugins and their scripts directly from SQL storage without
 * triggering a full database snapshot, retrying on concurrent plugin mutations.
 * 전체 데이터베이스 스냅샷을 트리거하지 않고 SQL 저장소에서 설치된 플러그인과
 * 스크립트를 직접 로드하며, 동시 플러그인 변경 시 재시도한다.
 *
 * @returns Legacy plugin records with consistent metadata and script pairs.
 *   메타데이터와 스크립트 쌍이 일관된 레거시 플러그인 레코드 목록.
 */
export async function loadPluginRecords(): Promise<RisuPlugin[]> {
  logger.debug("loading plugin records");
  const storage = await getSqlStorage();
  let lastRecords: RisuPlugin[] = [];
  for (let attempt = 0; attempt < MAX_PLUGIN_LOAD_ATTEMPTS; attempt++) {
    const version = storageVersion.plugin;
    const isLast = attempt === MAX_PLUGIN_LOAD_ATTEMPTS - 1;
    const plugins = await storage.plugin.loadAll();
    const records: RisuPlugin[] = [];
    for (const plugin of plugins) {
      const script = (await storage.plugin.script.load(plugin.id))?.script ?? "";
      if (!isLast && storageVersion.plugin !== version) break;
      const record = await buildVerifiedPluginRecord(storage, plugin, version, script);
      if (record) records.push(record);
    }
    if (storageVersion.plugin === version) return records;
    lastRecords = records;
  }
  logger.warn("plugin records changed during final load attempt");
  return lastRecords;
}
