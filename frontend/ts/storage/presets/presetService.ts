import { encryptBuffer, selectSingleFile } from "../../util/util";
import * as m from "src/paraglide/messages";
import { alertNormal } from "../../gui/alert";
import { safeStructuredClone } from "../../util/polyfill";
import { getSqlStorage } from "../sql/sqlStorageFactory";
import {
  PRESET_SETTING_KEYS,
  createPresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type {
  PresetFields,
  PresetUpdate,
} from "@risuai/protocol/domain/preset.ts";
import type {
  BotPresetSummary,
  ISqlStorage,
  StoredBotPreset,
} from "@risuai/storage-core/sqlStorage";
import {
  encode as encodeMsgpack,
} from "msgpackr/index-no-eval";
import * as fflate from "fflate";
import { encodeRPack } from "../../rpack/rpack_js";
import type { botPreset } from "@risuai/protocol/domain/database.ts";
import { createPresetSettingsState, type PresetApplyPolicy } from "./presetState";
import {
  buildDefaultImportedPreset,
  buildNaiPreset,
  buildStPreset,
  isNaiPreset,
  isStPreset,
  readImportedPreset,
  type ImportedPresetFile,
} from "./presetImport";
export {
  createActivePresetSnapshot,
  createPresetSettingsState,
} from "./presetState";
export { normalizePromptTemplate } from "./promptTemplateNormalization";

const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

/**
 * Removes the storage identity field from a cloned preset object.
 * 복제한 프리셋 객체에서 저장소 식별 필드를 제거합니다.
 */
function omitPresetId<T extends { id?: string }>(value: T): Omit<T, "id"> {
  const { id, ...rest } = value;
  void id;
  return rest;
}

/**
 * Builds a new preset payload with a fresh name and saves it at the end.
 * 새 이름을 가진 새 프리셋 페이로드를 만들어 끝에 저장합니다.
 */
async function saveImportedPreset(
  preset: Partial<botPreset> & { id?: string; name?: string },
): Promise<void> {
  const summaries = await listPresetSummaries();
  await savePresetToStorage(preset, summaries.length);
}

async function listPresetSummaries(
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
    name: row.name,
    image: row.image ?? "",
    apiType: row.apiType,
    aiModel: row.aiModel,
    hash: "",
  }));
}

async function loadPresetById(
  id: string,
  storage?: ISqlStorage,
): Promise<StoredBotPreset> {
  const sql = storage ?? (await getSqlStorage());
  const raw = await sql.preset.read(id, ...ALL_PRESET_READ_KEYS);
  const parsed = createPresetSettings(raw);
  return {
    ...parsed,
    id: raw.id,
    name: raw.name,
    image: raw.image ?? "",
  };
}

async function updateActivePreset(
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

async function activatePresetById(
  id: string,
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  await sql.preset.active.set(id);
}

async function savePresetToStorage(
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

export async function copyPreset(id: number) {
  const summaries = await listPresetSummaries();
  const source = await loadPresetById(summaries[id].id);
  const newPres = omitPresetId(safeStructuredClone(source));
  newPres.name = `${newPres.name ?? ""} Copy`;
  await savePresetToStorage(newPres, summaries.length);
}

export async function getPresetApplyPolicy(): Promise<PresetApplyPolicy> {
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "doNotChangeSeperateModels",
    "doNotChangeFallbackModels",
    "disableSeperateParameterChangeOnPresetChange",
  ]);
  return {
    doNotChangeSeperateModels: settings.doNotChangeSeperateModels ?? false,
    doNotChangeFallbackModels: settings.doNotChangeFallbackModels ?? false,
    disableSeperateParameterChangeOnPresetChange:
      settings.disableSeperateParameterChangeOnPresetChange ?? false,
  };
}

export async function changeToPreset(id = 0) {
  const summaries = await listPresetSummaries();
  if (!Number.isInteger(id) || id < 0 || id >= summaries.length) return;
  await activatePresetById(summaries[id].id);
}

export async function applyPresetToCurrentState(
  preset: botPreset,
): Promise<void> {
  await updateActivePreset(createPresetSettingsState(preset));
}

export async function downloadPreset(
  id: number,
  type: "json" | "risupreset" | "return" = "json",
) {
  const summaries = await listPresetSummaries();
  const pres = omitPresetId(
    safeStructuredClone(await loadPresetById(summaries[id].id)),
  );
  pres.openAIKey = "";
  pres.forceReplaceUrl = "";
  pres.forceReplaceUrl2 = "";
  pres.proxyKey = "";
  pres.textgenWebUIStreamURL = "";
  pres.textgenWebUIBlockingURL = "";

  if (type === "json") {
    const { downloadFile } = await import("../../core/globalApi.svelte");
    await downloadFile(
      `${pres.name ?? ""}_preset.json`,
      Buffer.from(JSON.stringify(pres, null, 2)),
    );
  } else {
    const buf = fflate.compressSync(
      encodeMsgpack({
        presetVersion: 2,
        type: "preset",
        preset: await encryptBuffer(encodeMsgpack(pres), "risupreset"),
      }),
    );

    const buf2 = await encodeRPack(buf);

    if (type === "risupreset") {
      const { downloadFile } = await import("../../core/globalApi.svelte");
      await downloadFile(`${pres.name ?? ""}_preset.risup`, buf2);
    } else {
      return {
        data: pres,
        buf: buf2,
      };
    }
  }

  alertNormal(m.successExport());

  return {
    data: pres,
    buf: null,
  };
}

export async function importPreset(
  f: ImportedPresetFile | null = null,
) {
  const file = f ?? (await selectSingleFile(["json", "preset", "risupreset", "risup"]));
  if (!file) return;

  const raw = await readImportedPreset(file);
  if (isNaiPreset(raw)) {
    await saveImportedPreset(buildNaiPreset(raw));
    return;
  }
  if (isStPreset(raw)) {
    await saveImportedPreset(buildStPreset(raw));
    return;
  }
  await saveImportedPreset(buildDefaultImportedPreset(raw));
}
