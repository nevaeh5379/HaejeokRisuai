import { getLogger } from "@logtape/logtape";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { storageVersion } from "src/ts/storage/sql/storageEvents.svelte";
import { toLegacyPlugin } from "../../legacyObjects";

const logger = getLogger(["haejeok", "plugin", "api"]);
const MAX_PLUGIN_LOAD_ATTEMPTS = 5;

/**
 * Reads every plugin with its script once. A plugin write that lands mid-read is
 * detected through the plugin storage version: before the final attempt the read is
 * abandoned so the caller retries from a clean state, and on the final attempt the
 * affected plugin's metadata is re-read (skipping it when deleted) so the returned
 * list still covers every installed plugin as a best-effort result.
 * 모든 플러그인과 스크립트를 한 번씩 읽는다. 읽기 중 끼어든 플러그인 쓰기는 플러그인
 * 저장소 버전으로 감지하며, 마지막 시도 전에는 읽기를 중단해 호출자가 깨끗한 상태에서
 * 재시도하게 한다. 마지막 시도에서는 영향을 받은 플러그인의 메타데이터를 다시 읽어
 * (삭제됐으면 건너뛰어) 반환 목록이 최선의 결과로 모든 설치된 플러그인을 포함하게 한다.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @param isFinalAttempt - Whether to return best-effort records instead of abandoning the read.
 *   읽기를 중단하는 대신 최선의 결과 레코드를 반환할지 여부.
 * @returns Records read without an interleaving write, `null` when a write interleaved
 *   before the final attempt. 끼어든 쓰기 없이 읽은 레코드, 마지막 시도 전에 쓰기가
 *   끼어들면 `null`.
 */
async function readPluginRecords(
  storage: ISqlStorage,
  isFinalAttempt: boolean,
): Promise<RisuPlugin[] | null> {
  const version = storageVersion.plugin;
  const records: RisuPlugin[] = [];
  let changed = false;
  for (const plugin of await storage.plugin.loadAll()) {
    const script = (await storage.plugin.script.load(plugin.id))?.script ?? "";
    if (storageVersion.plugin === version) {
      records.push(toLegacyPlugin(plugin, script));
      continue;
    }
    if (!isFinalAttempt) return null;
    changed = true;
    const latest = await storage.plugin.load(plugin.id);
    if (latest) records.push(toLegacyPlugin(latest, script));
  }
  if (changed) logger.warn("plugin records changed during final load attempt");
  return records;
}

/**
 * Loads all installed plugins and their scripts straight from SQL storage instead of
 * exporting a full database snapshot, retrying when a plugin write interleaves with
 * the read.
 * 전체 데이터베이스 스냅샷을 내보내는 대신 SQL 저장소에서 설치된 플러그인과 스크립트를
 * 직접 로드하며, 읽기 중 플러그인 쓰기가 끼어들면 재시도한다.
 *
 * @returns Legacy plugin records. 레거시 플러그인 레코드 목록.
 */
export async function loadPluginRecords(): Promise<RisuPlugin[]> {
  logger.debug("loading plugin records");
  const storage = await getSqlStorage();
  for (let attempt = 1; ; attempt++) {
    const records = await readPluginRecords(storage, attempt === MAX_PLUGIN_LOAD_ATTEMPTS);
    if (records) return records;
  }
}
