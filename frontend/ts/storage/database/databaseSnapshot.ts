import { getSettingsRecord } from "../sql/settingsStorage.svelte";
import { activePersonaState } from "../sql/activePersona.svelte";
import { moduleState } from "../sql/moduleStorage.svelte";
import { getActivePresetRecord } from "../sql/presetStorage.svelte";
import { safeStructuredClone } from "../../polyfill";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";

/**
 * Builds a detached legacy aggregate snapshot only at serialization and
 * external API boundaries. For full character/chat data, use
 * `ISqlStorage.exportSnapshot()`.
 */
export function createDatabaseSnapshot(): Database {
  const settings = getSettingsRecord();
  const activePersona = activePersonaState.active;
  const target: Partial<Database> = {
    ...(settings as Partial<Database>),
    ...(getActivePresetRecord() as Partial<Database>),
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
    modules: moduleState.list,
    enabledModules: moduleState.enabledModules,
  };
  try {
    return $state.snapshot(target) as Database;
  } catch {
    return safeStructuredClone(target) as Database;
  }
}
