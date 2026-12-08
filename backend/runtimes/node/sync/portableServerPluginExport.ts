import type { LegacyBackupSqlRecord } from "../../../../shared/backup/src/legacyRecords.ts";
import type { IPluginStorage } from "../../../../shared/protocol/domain/pluginStorage.ts";
import type { PluginMetadata } from "../../../../shared/protocol/domain/pluginTypes.ts";

/**
 * Yields the plugin records of a portable backup.
 *
 * Plugin metadata and its script live in separate domains, so the script is read
 * one plugin at a time; a plugin without a script is a corrupt backup.
 * 포터블 백업의 플러그인 레코드를 산출합니다. 플러그인 메타데이터와 스크립트는 별도
 * 도메인이므로 스크립트를 플러그인마다 하나씩 읽습니다. 스크립트가 없는 플러그인은
 * 손상된 백업입니다.
 *
 * @param plugin - Plugin storage domain. 플러그인 저장소 도메인입니다.
 * @returns Plugin records with their scripts. 스크립트를 포함한 플러그인 레코드입니다.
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
