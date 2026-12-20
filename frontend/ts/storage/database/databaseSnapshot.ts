import { getSqlStorage } from "../sql/sqlStorageFactory";
import { safeStructuredClone } from "../../util/polyfill";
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
export async function createDatabaseSnapshot(): Promise<Database> {
  const sql = await getSqlStorage();
  const persistedSettingKeys = await sql.setting.keys();
  const settings =
    persistedSettingKeys.length > 0
      ? await sql.setting.getMany(persistedSettingKeys)
      : {};

  const activePresetHandle = await sql.preset.active.get();
  let presetId: string | null = activePresetHandle?.id ?? null;
  if (!presetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    presetId = first[0]?.id ?? null;
  }
  let activePreset: {
    id: string | null;
    name: string;
    image: string;
    settings: ReturnType<typeof createPresetSettings>;
  };
  if (!presetId) {
    activePreset = {
      id: null,
      name: "",
      image: "",
      settings: createPresetSettings(),
    };
  } else {
    const targetPresetId = presetId;
    const raw = await sql.preset.read(
      targetPresetId,
      ...ALL_PRESET_READ_KEYS,
    );
    activePreset = {
      id: targetPresetId,
      name: raw.name ?? "",
      image: raw.image ?? "",
      settings: createPresetSettings(raw),
    };
  }

  const activePersonaHandle = await sql.persona.active.get();
  const activePersona = activePersonaHandle
    ? await activePersonaHandle.get()
    : (await sql.persona.list(
        { offset: 0, limit: 1 },
        "name",
        "icon",
        "personaPrompt",
        "note",
        "largePortrait",
      ))[0] ?? null;

  const moduleCount = await sql.module.count();
  const moduleRows =
    moduleCount > 0
      ? await sql.module.list({ offset: 0, limit: moduleCount })
      : [];
  const moduleIds = [...new Set(moduleRows.map((module) => module.id))];
  const modules: RisuModule[] = [];
  for (const id of moduleIds) {
    try {
      const { position: _position, ...module } = await sql.module.read(id);
      modules.push(module);
    } catch {
      // Missing module IDs are omitted from the snapshot.
    }
  }

  const enabledModules = Array.isArray(settings.enabledModules)
    ? settings.enabledModules
    : [];

  const target: Partial<Database> = {
    ...(settings as Partial<Database>),
    ...(activePreset.settings as Partial<Database>),
    ...(activePersona
      ? {
          username: activePersona.name,
          userIcon: activePersona.icon,
          userNote: activePersona.note ?? "",
          personaPrompt: activePersona.personaPrompt,
        }
      : {}),
    characters: [],
    personas: activePersona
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
      : [],
    selectedPersona: activePersona?.position ?? 0,
    modules,
    enabledModules,
  };
  return safeStructuredClone(target) as Database;
}
