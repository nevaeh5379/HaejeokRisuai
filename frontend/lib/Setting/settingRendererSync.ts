import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { PresetFields, PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import { PRESET_SETTING_KEYS } from "@risuai/protocol/domain/presetSchema.ts";
import type { SettingsState } from "src/ts/setting/types";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

/**
 * Resolves the id of the active preset, falling back to the first stored preset.
 * 활성 프리셋의 id를 결정하고, 없으면 저장된 첫 번째 프리셋으로 폴백합니다.
 *
 * @param sql - SQL storage handle. SQL 저장소 핸들입니다.
 * @returns Active preset id, or null when no preset is stored. 활성 프리셋 id이며, 저장된 프리셋이 없으면 null을 반환합니다.
 */
async function resolveActivePresetId(sql: ISqlStorage): Promise<string | null> {
  const active = await sql.preset.active.get();
  const activeId = active?.id;
  if (activeId) {
    return activeId;
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  return first[0]?.id ?? null;
}

/**
 * Builds a preset patch from preset-owned keys whose values changed.
 * 변경된 프리셋 소유 키들로 프리셋 패치를 만듭니다.
 *
 * @param current - Current root settings snapshot. 현재 루트 설정 스냅샷입니다.
 * @param previous - Previous root settings snapshot. 이전 루트 설정 스냅샷입니다.
 * @returns Patch containing only changed preset-owned values. 변경된 프리셋 소유 값만 담은 패치입니다.
 */
function buildPresetPatchFromDbState(
  current: Partial<SettingsState>,
  previous: Partial<SettingsState>,
): PresetUpdate {
  let patch: PresetUpdate = {};
  for (const key of PRESET_SETTING_KEYS) {
    const value = current[key];
    if (value === undefined) {
      continue;
    }
    if (JSON.stringify(previous[key]) !== JSON.stringify(value)) {
      patch = { ...patch, [key]: value };
    }
  }
  return patch;
}

/**
 * Persists changed root settings, routing preset-owned keys to the active preset.
 * 변경된 루트 설정을 저장하며, 프리셋 소유 키는 활성 프리셋으로 보냅니다.
 *
 * Preset-owned keys are diffed over every preset setting key. Other keys are
 * diffed over the keys currently persisted in the setting store, which covers
 * every value loaded into the renderer; newly introduced root keys are already
 * persisted immediately by the setting write path that created them.
 * 프리셋 소유 키는 모든 프리셋 설정 키를 대상으로 비교하고, 다른 키는 설정 저장소에 현재 저장된 키를 대상으로 비교합니다. 이는 렌더러에 로드된 모든 값을 포함하며, 새로 도입된 루트 키는 그 키를 만든 설정 쓰기 경로가 즉시 저장합니다.
 *
 * @param current - Current root settings snapshot. 현재 루트 설정 스냅샷입니다.
 * @param previous - Previous root settings snapshot, or null before the first load. 이전 루트 설정 스냅샷이며, 첫 로드 전에는 null입니다.
 * @returns Promise resolving when all changed values have been written. 변경된 값이 모두 기록될 때 완료되는 Promise입니다.
 */
export async function persistDbStateChanges(
  current: Partial<SettingsState>,
  previous: Partial<SettingsState> | null,
): Promise<void> {
  if (previous === null) {
    return;
  }
  const sql = await getSqlStorage();
  const presetPatch = buildPresetPatchFromDbState(current, previous);
  if (Object.keys(presetPatch).length > 0) {
    const targetId = await resolveActivePresetId(sql);
    if (targetId) {
      await sql.preset.update(targetId, presetPatch);
    }
  }
  const persistedKeys = await sql.setting.keys();
  for (const key of persistedKeys) {
    if (PRESET_SETTING_KEYS.find((presetKey) => presetKey === key) !== undefined) {
      continue;
    }
    const value = current[key];
    if (value === undefined) {
      continue;
    }
    if (JSON.stringify(previous[key]) !== JSON.stringify(value)) {
      await sql.setting.set(key, value);
    }
  }
}

/**
 * Builds a preset patch from read keys whose values changed.
 * 변경된 읽기 키들로 프리셋 패치를 만듭니다.
 *
 * @param current - Current preset fields. 현재 프리셋 필드입니다.
 * @param previous - Previous preset fields. 이전 프리셋 필드입니다.
 * @param readKeys - Preset keys to compare. 비교할 프리셋 키들입니다.
 * @returns Patch containing only changed values, excluding id and position. id와 position을 제외한 변경된 값만 담은 패치입니다.
 */
function buildPresetPatchFromFields(
  current: PresetFields,
  previous: PresetFields,
  readKeys: readonly (keyof PresetFields)[],
): PresetUpdate {
  let patch: PresetUpdate = {};
  for (const key of readKeys) {
    if (key === "id" || key === "position") {
      continue;
    }
    if (JSON.stringify(previous[key]) !== JSON.stringify(current[key])) {
      patch = { ...patch, [key]: current[key] };
    }
  }
  return patch;
}

/**
 * Persists changed preset fields through the active preset handle.
 * 변경된 프리셋 필드를 활성 프리셋 핸들을 통해 저장합니다.
 *
 * @param current - Current preset fields. 현재 프리셋 필드입니다.
 * @param previous - Previous preset fields, or null before the first load. 이전 프리셋 필드이며, 첫 로드 전에는 null입니다.
 * @param readKeys - Preset keys to compare. 비교할 프리셋 키들입니다.
 * @returns Promise resolving when the patch has been written. 패치가 기록될 때 완료되는 Promise입니다.
 */
export async function persistPresetFieldChanges(
  current: PresetFields,
  previous: PresetFields | null,
  readKeys: readonly (keyof PresetFields)[],
): Promise<void> {
  if (previous === null) {
    return;
  }
  const patch = buildPresetPatchFromFields(current, previous, readKeys);
  if (Object.keys(patch).length === 0) {
    return;
  }
  const sql = await getSqlStorage();
  let active = await sql.preset.active.get();
  if (!active) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    if (first.length === 0) {
      return;
    }
    active = sql.preset.ref(first[0].id);
  }
  await active.update(patch);
}
