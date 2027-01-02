import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { usePatchSave, useSettingsSave } from "./debouncedWrite";

export function useRootSettingsSave() {
  const save = useSettingsSave();

  function set<K extends keyof SettingFields>(key: K, value: SettingFields[K]) {
    save.schedule(async () => {
      const sql = await getSqlStorage();
      await sql.setting.set(key, value);
    }, key);
  }

  return {
    set,
    flush: save.flush,
    get pending() {
      return save.pending;
    },
  };
}

export function usePresetSave() {
  return usePatchSave<PresetUpdate>(async (patch, id) => {
    const sql = await getSqlStorage();
    await sql.preset.update(id, patch);
  });
}
