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
import { getSqlStorage, hasSqlStorage } from "./sqlStorageFactory";
import { onStorageChanged } from "./storageEvents.svelte";
import { safeStructuredClone } from "../../polyfill";

export type PresetLoadStatus = "idle" | "loading" | "ready" | "error";

const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

/**
 * Reactive settings of the currently active preset only.
 * Unselected presets are never kept in memory; load them on demand via
 * {@link loadPresetById}.
 */
export const activePreset: PresetSettings = $state(createPresetSettings());

/**
 * Lightweight reactive metadata for preset selection and listing.
 */
export const presetMeta = $state<{
  summaries: BotPresetSummary[];
  activeId: string;
  activeName: string;
  activeImage: string;
  activeRegex: botPreset["regex"];
  status: PresetLoadStatus;
  error: string | null;
}>({
  summaries: [],
  activeId: "",
  activeName: "",
  activeImage: "",
  activeRegex: [],
  status: "idle",
  error: null,
});

let baselineSnapshot = new Map<PresetSettingKey, string>();
let suppressAutoSave = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let autoSaveCleanup: (() => void) | null = null;

function serializeValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

function captureBaseline(): void {
  baselineSnapshot = new Map();
  for (const key of PRESET_SETTING_KEYS) {
    baselineSnapshot.set(key, serializeValue($state.snapshot(activePreset[key])));
  }
}

function applyFieldsToActivePreset(fields: Partial<PresetFields>): void {
  suppressAutoSave = true;
  try {
    const parsed = createPresetSettings(fields);
    for (const key of PRESET_SETTING_KEYS) {
      (activePreset as Record<string, unknown>)[key] = parsed[key];
    }
    if (typeof fields.id === "string") presetMeta.activeId = fields.id;
    if (typeof fields.name === "string") presetMeta.activeName = fields.name;
    presetMeta.activeImage = typeof fields.image === "string" ? fields.image : "";
    presetMeta.activeRegex = Array.isArray(parsed.regex) ? parsed.regex : [];
    captureBaseline();
  } finally {
    suppressAutoSave = false;
  }
}

function startActivePresetAutoSave(): void {
  if (autoSaveCleanup) return;
  autoSaveCleanup = $effect.root(() => {
    $effect(() => {
      const pendingPatch: PresetUpdate = {};
      let hasChanges = false;
      for (const key of PRESET_SETTING_KEYS) {
        const current = $state.snapshot(activePreset[key]);
        const serialized = serializeValue(current);
        if (!suppressAutoSave && baselineSnapshot.get(key) !== serialized) {
          (pendingPatch as Record<string, unknown>)[key] = safeStructuredClone(current);
          baselineSnapshot.set(key, serialized);
          hasChanges = true;
        }
      }
      if (!hasChanges || !presetMeta.activeId) return;
      const targetId = presetMeta.activeId;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        if (!hasSqlStorage()) return;
        void getSqlStorage().then((sql) =>
          sql.preset.update(targetId, pendingPatch),
        );
      }, 200);
    });
  });
}

/**
 * Returns the 0-based index of the active preset in {@link presetMeta.summaries}.
 */
export function getActivePresetIndex(): number {
  const idx = presetMeta.summaries.findIndex((s) => s.id === presetMeta.activeId);
  return idx >= 0 ? idx : 0;
}

/**
 * Returns a detached snapshot of the currently active preset's settings record.
 */
export function getActivePresetRecord(): PresetSettings {
  return safeStructuredClone($state.snapshot(activePreset));
}

/**
 * Returns a lightweight object representing the active preset metadata + settings.
 */
export function getActivePresetSummaryRecord(): StoredBotPreset | undefined {
  if (!presetMeta.activeId) return undefined;
  return {
    ...(safeStructuredClone($state.snapshot(activePreset)) as unknown as botPreset),
    id: presetMeta.activeId,
    name: presetMeta.activeName,
    image: presetMeta.activeImage,
  };
}

/**
 * Loads preset summaries and the active preset's full settings directly from
 * {@link ISqlStorage.preset}.
 *
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 */
export async function refreshPresetsFromStorage(
  storage?: ISqlStorage,
): Promise<StoredBotPreset | undefined> {
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return undefined;

  presetMeta.status = "loading";
  presetMeta.error = null;
  try {
    const rows = await sql.preset.list(
      { offset: 0, limit: 1000 },
      "name",
      "image",
      "apiType",
      "aiModel",
    );
    presetMeta.summaries = rows.map((row) => ({
      id: row.id,
      position: row.position,
      name: row.name,
      image: row.image ?? "",
      apiType: row.apiType ?? "",
      aiModel: row.aiModel ?? "",
      hash: "",
    }));

    let activeHandle = await sql.preset.active.get();
    if (!activeHandle && rows.length > 0) {
      await sql.preset.active.set(rows[0].id);
      activeHandle = sql.preset.ref(rows[0].id);
    }

    if (activeHandle) {
      const fields = await sql.preset.read(activeHandle.id, ...ALL_PRESET_READ_KEYS);
      applyFieldsToActivePreset(fields);
      presetMeta.status = "ready";
      startActivePresetAutoSave();
      return getActivePresetSummaryRecord();
    }

    presetMeta.activeId = "";
    presetMeta.activeName = "";
    presetMeta.activeImage = "";
    presetMeta.status = "ready";
    startActivePresetAutoSave();
    return undefined;
  } catch (error) {
    presetMeta.status = "error";
    presetMeta.error = error instanceof Error ? error.message : String(error);
    throw error;
  }
}

const recentLoadedPresets = new Map<string, StoredBotPreset>();

/**
 * Loads a single preset by ID directly from {@link ISqlStorage.preset.read}.
 *
 * @param id - Preset identifier.
 */
export async function loadPresetById(id: string): Promise<StoredBotPreset> {
  const sql = await getSqlStorage();
  const fields = await sql.preset.read(id, ...ALL_PRESET_READ_KEYS);
  const loaded: StoredBotPreset = {
    ...(safeStructuredClone(fields) as unknown as botPreset),
    id: fields.id,
  };
  recentLoadedPresets.delete(id);
  recentLoadedPresets.set(id, loaded);
  while (recentLoadedPresets.size > 2) {
    const oldest = recentLoadedPresets.keys().next().value;
    if (oldest) recentLoadedPresets.delete(oldest);
  }
  return loaded;
}

/**
 * Returns one of the two most recently loaded presets (used for diff views).
 *
 * @param id - Preset identifier.
 */
export function getRecentlyLoadedPreset(
  id: string | undefined,
): StoredBotPreset | undefined {
  if (!id) return undefined;
  return recentLoadedPresets.get(id);
}

/**
 * Updates a single setting key on the active preset and persists it directly.
 *
 * @param key - Preset setting key.
 * @param value - New value.
 */
export function setActivePresetSetting<K extends PresetSettingKey>(
  key: K,
  value: PresetSettings[K],
): void {
  activePreset[key] = value;
  if (presetMeta.activeId && hasSqlStorage()) {
    const patch: PresetUpdate = { [key]: safeStructuredClone(value) };
    baselineSnapshot.set(key, serializeValue(value));
    void getSqlStorage().then((sql) =>
      sql.preset.update(presetMeta.activeId, patch),
    );
  }
}

/**
 * Applies a preset's settings onto the active preset reactive state and persists.
 *
 * @param preset - Preset payload to apply.
 */
export function applyPresetValues(preset: Partial<botPreset>): void {
  const patch: PresetUpdate = {};
  suppressAutoSave = true;
  try {
    for (const key of PRESET_SETTING_KEYS) {
      if (key in preset && (preset as Record<string, unknown>)[key] !== undefined) {
        const val = safeStructuredClone((preset as Record<string, unknown>)[key]);
        (activePreset as Record<string, unknown>)[key] = val;
        (patch as Record<string, unknown>)[key] = val;
      }
    }
    captureBaseline();
  } finally {
    suppressAutoSave = false;
  }
  if (presetMeta.activeId && Object.keys(patch).length > 0 && hasSqlStorage()) {
    void getSqlStorage().then((sql) =>
      sql.preset.update(presetMeta.activeId, patch),
    );
  }
}

/**
 * Creates or updates a preset directly in {@link ISqlStorage.preset}.
 *
 * @param preset - Preset data to persist.
 * @param position - Optional target position for new presets.
 */
export async function savePresetToStorage(
  preset: botPreset & { id?: string },
  position?: number,
): Promise<string> {
  const sql = await getSqlStorage();
  const patch: PresetUpdate = {
    name: preset.name,
    image: preset.image,
  };
  for (const key of PRESET_SETTING_KEYS) {
    if (key in preset && (preset as Record<string, unknown>)[key] !== undefined) {
      (patch as Record<string, unknown>)[key] = safeStructuredClone(
        (preset as Record<string, unknown>)[key],
      );
    }
  }

  let targetId = preset.id;
  const exists = targetId
    ? presetMeta.summaries.some((s) => s.id === targetId)
    : false;
  if (exists && targetId) {
    await sql.preset.update(targetId, patch);
  } else {
    const created = await sql.preset.create(preset.name || "New Preset");
    targetId = created.id;
    await created.update(patch);
    if (typeof position === "number") {
      await sql.preset.move(targetId, position);
    }
  }
  await refreshPresetsFromStorage(sql);
  return targetId;
}

/**
 * Activates a preset by ID in {@link ISqlStorage.preset.active} and refreshes active state.
 *
 * @param id - Preset identifier to activate.
 */
export async function activatePresetById(id: string): Promise<void> {
  const sql = await getSqlStorage();
  await sql.preset.active.set(id);
  await refreshPresetsFromStorage(sql);
}

/**
 * Reorders presets by ID directly via {@link ISqlStorage.preset.move}.
 *
 * @param ids - Ordered preset IDs.
 */
export async function reorderPresetsInStorage(ids: string[]): Promise<void> {
  const sql = await getSqlStorage();
  for (let pos = 0; pos < ids.length; pos++) {
    await sql.preset.move(ids[pos], pos);
  }
  await refreshPresetsFromStorage(sql);
}

/**
 * Deletes a preset by ID directly via {@link ISqlStorage.preset.delete}.
 *
 * @param id - Preset identifier to delete.
 */
export async function deletePresetFromStorage(id: string): Promise<void> {
  const sql = await getSqlStorage();
  await sql.preset.delete(id);
  await refreshPresetsFromStorage(sql);
}

onStorageChanged("preset", () => {
  if (!saveTimer) {
    return refreshPresetsFromStorage();
  }
});
