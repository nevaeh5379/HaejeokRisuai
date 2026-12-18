import type { botPreset } from "@risuai/protocol/domain/database.ts";
import type {
  PresetFields,
  PresetUpdate,
} from "@risuai/protocol/domain/preset.ts";
import {
  PRESET_SETTING_KEYS,
  createPresetSettings,
  type PresetSettingKey,
  type PresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type {
  BotPresetSummary,
  ISqlStorage,
  StoredBotPreset,
} from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "./sqlStorageFactory";

const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

/**
 * Lists lightweight summaries for all stored presets directly from SQL storage.
 * SQL 저장소에서 모든 저장된 프리셋의 경량 요약 목록을 직접 조회합니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Ordered preset summaries. 위치 순으로 정렬된 프리셋 요약 목록입니다.
 */
export async function listPresetSummaries(
  storage?: ISqlStorage,
): Promise<BotPresetSummary[]> {
  const sql = storage ?? (await getSqlStorage());
  const total = await sql.preset.count();
  if (total === 0) return [];
  const rows = await sql.preset.list(
    { offset: 0, limit: total },
    "name",
    "image",
    "apiType",
    "aiModel",
  );
  return rows.map((row) => ({
    id: row.id,
    position: row.position,
    name: row.name ?? "",
    image: row.image ?? "",
    apiType: row.apiType ?? "",
    aiModel: row.aiModel ?? "",
    hash: "",
  }));
}

/**
 * Reads specific fields of the currently active preset directly from SQL storage.
 * Returns defaults when no preset exists.
 *
 * 현재 활성 프리셋의 지정 필드를 SQL 저장소에서 직접 읽습니다.
 * 프리셋이 없으면 기본값을 반환합니다.
 *
 * @typeParam K - Preset fields to read. 조회할 프리셋 필드 키입니다.
 * @param keys - Field keys to project. 조회할 필드 키 목록입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Active preset ID and requested fields, or `null` if no preset exists. 활성 프리셋 ID와 요청 필드이며 프리셋이 없으면 `null`입니다.
 */
export async function readActivePresetFields<K extends keyof PresetFields>(
  keys: readonly [K, ...K[]],
  storage?: ISqlStorage,
): Promise<(Pick<PresetFields, K> & { id: string }) | null> {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.preset.active.get();
  if (active) {
    const fields = await active.get(...keys);
    return { ...fields, id: active.id };
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return null;
  const fields = await sql.preset.read(first[0].id, ...keys);
  return { ...fields, id: first[0].id };
}

/**
 * Loads the full normalized settings of the currently active preset without caching.
 * 캐싱 없이 현재 활성 프리셋의 정규화된 전체 설정을 로드합니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Active preset settings and metadata. 활성 프리셋 설정과 메타데이터입니다.
 */
export async function loadActivePreset(
  storage?: ISqlStorage,
): Promise<{ id: string | null; name: string; image: string; settings: PresetSettings }> {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.preset.active.get();
  let targetId: string | null = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first[0]?.id ?? null;
  }
  if (!targetId) {
    return {
      id: null,
      name: "",
      image: "",
      settings: createPresetSettings(),
    };
  }
  const raw = await sql.preset.read(targetId, ...ALL_PRESET_READ_KEYS);
  return {
    id: targetId,
    name: raw.name ?? "",
    image: raw.image ?? "",
    settings: createPresetSettings(raw),
  };
}

/**
 * Loads a single preset by ID directly from SQL storage.
 * ID로 단일 프리셋을 SQL 저장소에서 직접 로드합니다.
 *
 * @param id - Preset ID to load. 로드할 프리셋 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Full stored preset record. 저장된 프리셋 전체 레코드입니다.
 */
export async function loadPresetById(
  id: string,
  storage?: ISqlStorage,
): Promise<StoredBotPreset> {
  const sql = storage ?? (await getSqlStorage());
  const raw = await sql.preset.read(id, ...ALL_PRESET_READ_KEYS);
  const parsed = createPresetSettings(raw);
  return {
    ...parsed,
    id: raw.id,
    name: raw.name ?? "",
    image: raw.image,
  } as StoredBotPreset;
}

/**
 * Updates fields on the currently active preset in SQL storage.
 * SQL 저장소의 현재 활성 프리셋 필드를 업데이트합니다.
 *
 * @param patch - Partial preset fields to update. 업데이트할 프리셋 필드입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function updateActivePreset(
  patch: PresetUpdate,
  storage?: ISqlStorage,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  const sql = storage ?? (await getSqlStorage());
  let active = await sql.preset.active.get();
  if (!active) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    if (first.length === 0) return;
    active = sql.preset.ref(first[0].id);
  }
  await active.update(patch);
}

/**
 * Updates a single setting key on the currently active preset.
 * 현재 활성 프리셋의 단일 설정 키를 업데이트합니다.
 *
 * @typeParam K - Preset setting key. 프리셋 설정 키입니다.
 * @param key - Key to update. 수정할 키입니다.
 * @param value - New value to persist. 저장할 새 값입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function setActivePresetSetting<K extends PresetSettingKey>(
  key: K,
  value: PresetSettings[K],
  storage?: ISqlStorage,
): Promise<void> {
  await updateActivePreset({ [key]: value } as PresetUpdate, storage);
}

/**
 * Persists a preset as active by ID.
 * 지정한 ID의 프리셋을 활성 프리셋으로 설정합니다.
 *
 * @param id - Preset ID to activate. 활성화할 프리셋 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function activatePresetById(
  id: string,
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  await sql.preset.active.set(id);
}

/**
 * Saves a preset to SQL storage (creating it if no ID is present, or updating it otherwise).
 * 프리셋을 SQL 저장소에 저장합니다(ID가 없으면 생성하고 있으면 업데이트합니다).
 *
 * @param preset - Preset payload to save. 저장할 프리셋 데이터입니다.
 * @param position - Optional target position when creating or moving. 생성 또는 이동 시 목표 위치입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Saved preset ID. 저장된 프리셋 ID입니다.
 */
export async function savePresetToStorage(
  preset: Partial<botPreset> & { id?: string; name?: string },
  position?: number,
  storage?: ISqlStorage,
): Promise<string> {
  const sql = storage ?? (await getSqlStorage());
  const normalized = createPresetSettings(preset);
  const patch: PresetUpdate = {
    ...normalized,
    name: preset.name ?? "New Preset",
    ...(preset.image !== undefined ? { image: preset.image } : {}),
  };
  if (preset.id) {
    await sql.preset.update(preset.id, patch);
    if (position !== undefined) {
      await sql.preset.move(preset.id, position);
    }
    return preset.id;
  }
  const created = await sql.preset.create(patch.name ?? "New Preset");
  await created.update(patch);
  if (position !== undefined) {
    await sql.preset.move(created.id, position);
  }
  return created.id;
}

/**
 * Deletes a preset from SQL storage by ID.
 * ID로 SQL 저장소에서 프리셋을 삭제합니다.
 *
 * @param id - Preset ID to delete. 삭제할 프리셋 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function deletePresetFromStorage(
  id: string,
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  await sql.preset.delete(id);
}

/**
 * Reorders presets in SQL storage to match the given ordered list of IDs.
 * 주어진 ID 순서에 맞게 SQL 저장소의 프리셋 순서를 재정렬합니다.
 *
 * @param orderedIds - Preset IDs in desired display order. 원하는 표시 순서의 프리셋 ID 목록입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function reorderPresetsInStorage(
  orderedIds: readonly string[],
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  for (let i = 0; i < orderedIds.length; i += 1) {
    await sql.preset.move(orderedIds[i], i);
  }
}
