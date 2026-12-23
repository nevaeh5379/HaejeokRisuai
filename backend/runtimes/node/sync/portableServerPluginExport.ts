import type { LegacyBackupSqlRecord } from "../../../../shared/backup/src/format/legacyRecords.ts";
import type { IPluginStorage } from "../../../../shared/protocol/domain/pluginStorage.ts";
import type { PluginMetadata } from "../../../../shared/protocol/domain/pluginTypes.ts";

/**
 * Yields the plugin records of a portable backup.
 *
 * Plugin metadata and its script live in separate domains, so each script is
 * read one plugin at a time; a missing script indicates a corrupt backup.
 * 포터블 백업의 플러그인 레코드를 산출한다. 메타데이터와 스크립트는 별도
 * 도메인이므로 플러그인마다 스크립트를 읽으며, 스크립트가 없으면 손상된 백업이다.
 *
 * @param plugin - Plugin storage domain. 플러그인 저장소 도메인.
 * @returns Plugin records with their scripts. 스크립트를 포함한 플러그인 레코드.
 */
export async function* iterateServerBackupPlugins(
  plugin: IPluginStorage,
): AsyncGenerator<Extract<LegacyBackupSqlRecord, { type: "plugin" }>> {
  const plugins: PluginMetadata[] = await plugin.loadAll();
  for (const [position, metadata] of plugins.entries()) {
    const script = await plugin.script.load(metadata.id);
    if (!script) {
      throw new Error(`Backup could not load plugin script ${metadata.id}`);
    }

    yield {
      type: "plugin",
      id: metadata.id,
      position,
      data: metadata,
      script: script.script,
    };
  }
}
