import { getSqlStorage } from "../sql/sqlStorageFactory";
import { loadActivePersona } from "../sql/personaActions";
import { loadActivePreset } from "../sql/presetActions";
import { loadModulesByIds } from "../sql/moduleActions";
import { safeStructuredClone } from "../../polyfill";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";

/**
 * Builds a detached legacy aggregate snapshot only at serialization and
 * external API boundaries. For full character/chat data, use
 * `ISqlStorage.exportSnapshot()`.
 */
export async function createDatabaseSnapshot(): Promise<Database> {
  const sql = await getSqlStorage();
  const settingKeys = await sql.setting.keys();
  const settings =
    settingKeys.length > 0 ? await sql.setting.getMany(settingKeys) : {};
  const activePreset = await loadActivePreset(sql);
  const activePersona = await loadActivePersona(sql);

  const moduleCount = await sql.module.count();
  const moduleRows =
    moduleCount > 0
      ? await sql.module.list({ offset: 0, limit: moduleCount })
      : [];
  const modules = await loadModulesByIds(
    moduleRows.map((module) => module.id),
    sql,
  );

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
