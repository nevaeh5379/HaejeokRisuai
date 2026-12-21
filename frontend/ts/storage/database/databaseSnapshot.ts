import { getSqlStorage } from "../sql/sqlStorageFactory";
import { safeStructuredClone } from "../../util/polyfill";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import {
  PRESET_SETTING_KEYS,
  createPresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";

const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

/**
 * Builds a detached legacy aggregate snapshot only at serialization and
 * external API boundaries. For full character/chat data, use
 * `ISqlStorage.exportSnapshot()`.
 */
type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

async function loadSnapshotSettings(sql: SqlStorage) {
  const persistedSettingKeys = await sql.setting.keys();
  if (persistedSettingKeys.length === 0) return {};
  return await sql.setting.getMany(persistedSettingKeys);
}

async function loadActivePreset(sql: SqlStorage) {
  const activePresetHandle = await sql.preset.active.get();
  let presetId: string | null = activePresetHandle?.id ?? null;
  if (!presetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    presetId = first.length > 0 ? first[0].id : null;
  }
  if (!presetId) {
    return {
      id: null,
      name: "",
      image: "",
      settings: createPresetSettings(),
    };
  }
  const raw = await sql.preset.read(presetId, ...ALL_PRESET_READ_KEYS);
  const rawName = objectProperty(raw, "name");
  const rawImage = objectProperty(raw, "image");
  return {
    id: presetId,
    name: typeof rawName === "string" ? rawName : "",
    image: typeof rawImage === "string" ? rawImage : "",
    settings: createPresetSettings(raw),
  };
}

async function loadActivePersona(sql: SqlStorage) {
  const activePersonaHandle = await sql.persona.active.get();
  if (activePersonaHandle) return await activePersonaHandle.get();
  const rows = await sql.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return rows.length > 0 ? rows[0] : null;
}

async function loadSnapshotModules(sql: SqlStorage): Promise<RisuModule[]> {
  const moduleCount = await sql.module.count();
  if (moduleCount <= 0) return [];
  const moduleRows = await sql.module.list({ offset: 0, limit: moduleCount });
  const moduleIds = [...new Set(moduleRows.map((module) => module.id))];
  const modules: RisuModule[] = [];
  for (const id of moduleIds) {
    try {
      const module = { ...(await sql.module.read(id)) };
      Reflect.deleteProperty(module, "position");
      modules.push(module);
    } catch {
      // Missing module IDs are omitted from the snapshot.
    }
  }
  return modules;
}

/**
 * Builds a detached legacy aggregate snapshot only at serialization and
 * external API boundaries. For full character/chat data, use
 * `ISqlStorage.exportSnapshot()`.
 */
export async function createDatabaseSnapshot(): Promise<Database>;
export async function createDatabaseSnapshot(): Promise<unknown> {
  const sql = await getSqlStorage();
  const settings = await loadSnapshotSettings(sql);
  const activePreset = await loadActivePreset(sql);
  const activePersona = await loadActivePersona(sql);
  const modules = await loadSnapshotModules(sql);
  const enabledModules = Array.isArray(settings.enabledModules)
    ? settings.enabledModules
    : [];

  const personaFields = activePersona
    ? {
        username: activePersona.name,
        userIcon: activePersona.icon,
        userNote: activePersona.note ?? "",
        personaPrompt: activePersona.personaPrompt,
      }
    : {};
  const personas = activePersona
    ? [
        {
          personaPrompt: activePersona.personaPrompt,
          name: activePersona.name,
          icon: activePersona.icon,
          note: activePersona.note,
          largePortrait: activePersona.largePortrait,
          id: activePersona.id,
        },
      ]
    : [];
  const target = {
    ...settings,
    ...activePreset.settings,
    ...personaFields,
    characters: [],
    personas,
    selectedPersona: activePersona ? activePersona.position : 0,
    modules,
    enabledModules,
  };
  return safeStructuredClone(target);
}
