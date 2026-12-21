import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { changeUserPersona } from "./persona";

import { safeStructuredClone } from "../util/polyfill";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { Loadout } from "../../../shared/protocol/domain/loadout.ts";

/**
 * Reads the display name of the active preset, falling back to the first
 * listed preset.
 * 활성 프리셋의 표시 이름을 읽으며, 없으면 첫 번째 프리셋을 사용합니다.
 */
async function readActivePresetName(sql: ISqlStorage): Promise<string | null> {
  const active = await sql.preset.active.get();
  if (active) return (await sql.preset.read(active.id, "name")).name;
  const presets = await sql.preset.list({ offset: 0, limit: 1 });
  const first = presets.at(0);
  if (!first) return null;
  return (await sql.preset.read(first.id, "name")).name;
}

/**
 * Reads the active persona, falling back to the first listed persona
 * summary.
 * 활성 페르소나를 읽으며, 없으면 첫 번째 페르소나 요약을 사용합니다.
 */
async function readActivePersona(sql: ISqlStorage) {
  const active = await sql.persona.active.get();
  if (active) return await active.get();
  const personas = await sql.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return personas.at(0) ?? null;
}

export async function makeLoadout(options: { name: string }): Promise<Loadout> {
  const sql = await getSqlStorage();
  const chaId = activeSelection.chaId;
  const [character, presetName, persona, settings] = await Promise.all([
    chaId ? sql.character.read(chaId, "image") : Promise.resolve(null),
    readActivePresetName(sql),
    readActivePersona(sql),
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
    presetName: presetName ?? "",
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
    const total = await sql.preset.count();
    const summaries = total > 0
      ? await sql.preset.list(
          { offset: 0, limit: total },
          "name",
          "image",
          "apiType",
          "aiModel",
        )
      : [];
    const preset = summaries.find((p) => p.name === loadout.presetName);
    if (preset) await sql.preset.active.set(preset.id);
  }
  if (apply.includes("modules")) {
    await sql.setting.set("enabledModules", [...new Set(loadout.modules)]);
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
  void loadout;
}

export function importLoadout() {
  //TODO
}
