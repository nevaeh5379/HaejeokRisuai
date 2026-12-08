import { activeCharacterState } from "src/ts/storage/sql/activeCharacter.svelte";
import { changeUserPersona } from "./persona";
import { changeToPreset } from "./storage/presets/presetService";

import { safeStructuredClone } from "./polyfill";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import {
  getActivePresetSummaryRecord,
  presetMeta,
} from "./storage/sql/presetStorage.svelte";
import { activePersonaState } from "./storage/sql/activePersona.svelte";
import {
  moduleState,
  setEnabledModules,
} from "./storage/sql/moduleStorage.svelte";

import type { Loadout } from "../../shared/protocol/domain/loadout.ts";

export function makeLoadout(options: { name: string }): Loadout {
  const character = activeCharacterState.character;
  const id = crypto.randomUUID();
  const preset = getActivePresetSummaryRecord();
  const icons = [];

  if (character?.image) icons.push(character.image);

  return safeStructuredClone({
    name: options.name,
    id: id,
    lastUsed: Date.now(),
    favorite: false,
    characterIds: character ? [character.chaId] : [],
    modules: moduleState.enabledModules,
    globalVariables: appSettings.globalChatVariables,
    presetName: preset?.name ?? "",
    personaId: activePersonaState.active?.id,
    icons: icons,
  });
}

type LoadoutApplyOption = "modules" | "globalVariables" | "preset" | "persona";

export function applyLoadout(
  loadout: Loadout,
  apply: LoadoutApplyOption[] = [
    "modules",
    "globalVariables",
    "preset",
    "persona",
  ],
) {
  loadout.lastUsed = Date.now();
  const char = activeCharacterState.character;
  if (char) loadout.characterIds.push(char.chaId);

  if (apply.includes("persona") && loadout.personaId) {
    void changeUserPersona(loadout.personaId);
  }
  if (apply.includes("preset")) {
    const presetIndex = presetMeta.summaries.findIndex(
      (p) => p.name === loadout.presetName,
    );
    if (presetIndex !== -1) changeToPreset(presetIndex);
  }
  if (apply.includes("modules")) void setEnabledModules(loadout.modules);

  if (apply.includes("globalVariables")) {
    appSettings.globalChatVariables = loadout.globalVariables;
  }

  appSettings.lastLoadedLoadoutName = loadout.name;
}

export function saveCurrentLoadout(name: string) {
  const loadout = makeLoadout({ name });
  appSettings.loadouts ??= [];
  appSettings.loadouts.push(loadout);
  return loadout;
}

export function exportLoadout(loadout: Loadout) {
  //TODO
}

export function importLoadout() {
  //TODO
}
