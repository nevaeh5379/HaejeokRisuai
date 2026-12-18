import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { changeUserPersona } from "./persona";

import { safeStructuredClone } from "./polyfill";
import {
  activatePresetById,
  listPresetSummaries,
  readActivePresetFields,
} from "./storage/sql/presetActions";
import { loadActivePersona } from "./storage/sql/personaActions";
import { setEnabledModules } from "./storage/sql/moduleActions";

import type { Loadout } from "../../shared/protocol/domain/loadout.ts";

export async function makeLoadout(options: { name: string }): Promise<Loadout> {
  const sql = await getSqlStorage();
  const chaId = activeSelection.chaId;
  const [character, preset, persona, settings] = await Promise.all([
    chaId ? sql.character.read(chaId, "image") : Promise.resolve(null),
    readActivePresetFields(["name"], sql),
    loadActivePersona(sql),
    sql.setting.getMany(["enabledModules", "globalChatVariables"]),
  ]);
  const id = crypto.randomUUID();
  const icons: string[] = [];

  if (character?.image) icons.push(character.image);

  return safeStructuredClone({
    name: options.name,
    id: id,
    lastUsed: Date.now(),
    favorite: false,
    characterIds: chaId ? [chaId] : [],
    modules: settings.enabledModules ?? [],
    globalVariables: settings.globalChatVariables ?? {},
    presetName: preset?.name ?? "",
    personaId: persona?.id ?? "",
    icons: icons,
  });
}

type LoadoutApplyOption = "modules" | "globalVariables" | "preset" | "persona";

export async function applyLoadout(
  loadout: Loadout,
  apply: LoadoutApplyOption[] = [
    "modules",
    "globalVariables",
    "preset",
    "persona",
  ],
) {
  loadout.lastUsed = Date.now();
  const sql = await getSqlStorage();
  const chaId = activeSelection.chaId;
  if (chaId) loadout.characterIds.push(chaId);

  if (apply.includes("persona") && loadout.personaId) {
    await changeUserPersona(loadout.personaId);
  }
  if (apply.includes("preset")) {
    const summaries = await listPresetSummaries(sql);
    const preset = summaries.find((p) => p.name === loadout.presetName);
    if (preset) await activatePresetById(preset.id, sql);
  }
  if (apply.includes("modules")) {
    await setEnabledModules(loadout.modules, sql);
  }

  if (apply.includes("globalVariables")) {
    await sql.setting.set("globalChatVariables", loadout.globalVariables);
  }

  await sql.setting.set("lastLoadedLoadoutName", loadout.name);
}

export async function saveCurrentLoadout(name: string) {
  const loadout = await makeLoadout({ name });
  const sql = await getSqlStorage();
  const loadouts = (await sql.setting.get("loadouts")) ?? [];
  await sql.setting.set("loadouts", [...loadouts, loadout]);
  return loadout;
}

export function exportLoadout(loadout: Loadout) {
  //TODO
}

export function importLoadout() {
  //TODO
}
