import { restoreRecordSchema } from "../../shared/protocol/domain/restoreRecord.ts";
import { iterateLegacyBackupSqlRecords } from "../../shared/backup/src/format/legacyRecords.ts";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type {
  ISqlStorage,
  RestoreRecord,
} from "../../shared/storage/src/sqlStorage.ts";
import { RESTORE_APPLY_BATCH_RECORDS } from "./restoreRecordPlan.ts";

/** Streams a snapshot into the same bounded queue used by portable backups. 스냅샷을 포터블 백업과 동일한 크기 제한 큐로 스트리밍한다. */
export async function replaceDatabase(
  storage: ISqlStorage,
  database: Partial<Database>,
  onProgress?: (status: string, progress?: number) => void,
): Promise<boolean> {
  const {
    plugins,
    NAIsettings,
    presetRegex,
    reasoningEffort,
    hypaV3Settings,
    hypaV3Presets,
    ...fields
  } = database;
  const source = {
    NAISettings: NAIsettings,
    regex: presetRegex,
    reasonEffort: reasoningEffort,
    ...fields,
    hypaV3Settings: hypaV3Settings && runtimeMemorySettings(hypaV3Settings),
    hypaV3Presets: hypaV3Presets?.map((preset) => ({
      ...preset,
      settings: runtimeMemorySettings(preset.settings),
    })),
  };
  await storage.restore.begin({ sourceRevision: 0, recordCount: 0 });
  const batch: RestoreRecord[] = [];
  try {
    for (const record of iterateLegacyBackupSqlRecords(source)) {
      batch.push(restoreRecordSchema.parse(record));
      if (batch.length === RESTORE_APPLY_BATCH_RECORDS) {
        await storage.restore.append(batch);
        batch.length = 0;
      }
    }
    for (const [position, plugin] of (plugins ?? []).entries()) {
      const { script, ...data } = plugin;
      batch.push({ type: "plugin", id: plugin.name, position, data, script });
      if (batch.length === RESTORE_APPLY_BATCH_RECORDS) {
        await storage.restore.append(batch);
        batch.length = 0;
      }
    }
    if (batch.length) await storage.restore.append(batch);
    await storage.restore.apply({
      onProgress: ({ applied, total }) =>
        onProgress?.("Replacing database", applied / Math.max(1, total)),
    });
    return true;
  } finally {
    await storage.restore.abort();
  }
}

/** Removes the legacy model selector from memory settings. 메모리 설정에서 기존 모델 선택 필드를 제거한다. */
function runtimeMemorySettings(input: Database["hypaV3Settings"]) {
  const settings: Partial<Database["hypaV3Settings"]> = { ...input };
  delete settings.summarizationModel;
  return settings;
}
