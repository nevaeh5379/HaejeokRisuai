import { encryptBuffer, selectSingleFile } from "../../util/util";
import * as m from "src/paraglide/messages";
import { alertNormal } from "../../gui/alert";
import { safeStructuredClone } from "../../util/polyfill";
import { getSqlStorage } from "../sql/sqlStorageFactory";
import {
  PRESET_SETTING_KEYS,
  presetSchema,
} from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import type {
  BotPresetSummary,
  ISqlStorage,
  StoredBotPreset,
} from "@risuai/storage-core/sqlStorage";
import { encode as encodeMsgpack } from "msgpackr/index-no-eval";
import * as fflate from "fflate";
import { encodeRPack } from "../../rpack/rpack_js";
import type { botPreset } from "@risuai/protocol/domain/database.ts";
import {
  parseImportedPreset,
  type ImportedPreset,
  type ImportedPresetFile,
} from "./presetImport";

/**
 * Removes the storage identity field from a cloned preset object.
 * 복제한 프리셋 객체에서 저장소 식별 필드를 제거함.
 */
function omitPresetId<T extends { id?: string }>(value: T): Omit<T, "id"> {
  const { id, ...rest } = value;
  void id;
  return rest;
}

/**
 * Saves an imported preset payload at the end of the preset list.
 * 가져온 프리셋 페이로드를 프리셋 목록 끝에 저장함.
 *
 * @param preset - Parsed imported preset payload. 파싱된 가져온 프리셋 페이로드.
 */
async function saveImportedPreset(preset: ImportedPreset): Promise<void> {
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
  const { name, image, ...settings } = await sql.preset.read(
    id,
    "name",
    "image",
    ...PRESET_SETTING_KEYS,
  );
  return {
    ...settings,
    id,
    name,
    image: image ?? "",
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
  preset: ImportedPreset,
  position?: number,
  storage?: ISqlStorage,
): Promise<string> {
  const sql = storage ?? (await getSqlStorage());
  const { id, name, image, openAIKey, forceReplaceUrl2, ...rawSettings } =
    preset;
  void openAIKey;
  void forceReplaceUrl2;
  const normalized = presetSchema.parse(rawSettings);
  const patch: PresetUpdate = {
    ...normalized,
    name: name ?? "New Preset",
    ...(image !== undefined ? { image } : {}),
  };
  if (id) {
    await sql.preset.update(id, patch);
    if (position !== undefined) {
      await sql.preset.move(id, position);
    }
    return id;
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

export async function changeToPreset(id = 0) {
  const summaries = await listPresetSummaries();
  if (!Number.isInteger(id) || id < 0 || id >= summaries.length) return;
  await activatePresetById(summaries[id].id);
}

export async function applyPresetToCurrentState(
  preset: botPreset,
): Promise<void> {
  const { name, image, openAIKey, forceReplaceUrl2, ...rawSettings } = preset;
  void name;
  void image;
  void openAIKey;
  void forceReplaceUrl2;
  await updateActivePreset(
    presetSchema.parse({
      ...rawSettings,
      openrouterSubRequestModel: rawSettings.openrouterRequestModel,
      customProxySubRequestModel: rawSettings.customProxyRequestModel,
    }),
  );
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

/**
 * Selects and imports a preset file into storage.
 * 프리셋 파일을 선택해 저장소로 가져옴.
 *
 * @param f - Optional preset file override. 선택적 프리셋 파일 지정.
 */
export async function importPreset(f: ImportedPresetFile | null = null) {
  const file =
    f ?? (await selectSingleFile(["json", "preset", "risupreset", "risup"]));
  if (!file) return;

  const preset = await parseImportedPreset(file);
  await saveImportedPreset(preset);
}
