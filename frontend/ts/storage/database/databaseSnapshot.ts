import { getSettingsRecord } from "../sql/settingsStorage.svelte";
import { charactersState } from "src/ts/storage/sql/characterStorage.svelte";
import { activePersonaState } from "../sql/activePersona.svelte";
import { moduleState } from "../sql/moduleStorage.svelte";
import {
  getActivePresetRecord,
  presetMeta,
} from "../sql/presetStorage.svelte";
import { safeStructuredClone } from "../../polyfill";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";

/** Builds a detached aggregate only at serialization and external API boundaries. */
export function createDatabaseSnapshot(): Database {
  const settings = getSettingsRecord();
  const activePersona = activePersonaState.active;
  const target: Partial<Database> = {
    ...settings,
    ...getActivePresetRecord(),
    ...(activePersona
      ? {
          username: activePersona.name,
          userIcon: activePersona.icon,
          userNote: activePersona.note ?? "",
          personaPrompt: activePersona.personaPrompt,
        }
      : {}),
    characters: charactersState.list,
    personas: activePersona ? [activePersona] : [],
    selectedPersona: activePersona?.position ?? 0,
    modules: moduleState.list,
    enabledModules: moduleState.enabledModules,
    moduleFolders: moduleState.folders,
    moduleOrder: moduleState.order,
    moduleSandboxGroups: moduleState.sandboxGroups,
    activeBotPresetId: presetMeta.activeId || undefined,
  };
  try {
    return $state.snapshot(target) as Database;
  } catch {
    return safeStructuredClone(target) as Database;
  }
}
