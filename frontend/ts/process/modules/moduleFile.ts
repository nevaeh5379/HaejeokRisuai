import * as m from "src/paraglide/messages";
import {
  alertClear,
  alertConfirm,
  alertError,
  alertNormal,
  alertStore,
  alertWait,
} from "../../gui/alert";
import { z } from "zod";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import type { RisuModule } from "../../../../shared/protocol/domain/modules.ts";
import {
  AppendableBuffer,
  downloadFile,
  readImage,
  saveAsset,
} from "../../core/globalApi.svelte";
import { selectSingleFile, sleep } from "../../util/util";
import { v4 } from "uuid";
import { compressImage } from "../../media";
import {
  convertCharacterToModule,
  convertModuleToCharacter,
} from "../../character/convert";
import { exportCharacterCard } from "../../character/cards/export";
import { importCharacterProcess } from "../../character/cards/import";
import { safeStructuredClone } from "../../util/polyfill";
import {
  convertExternalLorebookValue,
  decodeRPackToBytes,
  encodeRPackToBytes,
  parseCustomScriptArray,
  parseLoreBookArray,
  parseRisuModule,
  readJsonString,
} from "./moduleParsing";
import { installModule, loadModuleById } from "./moduleStorage";

const MAX_CONCURRENT_ASSET_SAVES = 10;
const RETRY_DELAY_MS = 5000;
const MAX_RETRIES = 3;

const moduleFileMainSchema = z.object({
  type: z.literal("risuModule"),
  module: z.unknown(),
});

/**
 * Reads an own property value from a parsed JSON object.
 * 파싱된 JSON 객체에서 자체 속성 값을 읽습니다.
 */
function readOwnJsonValue(
  obj: JsonObject,
  key: string,
): JsonValue | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

type AssetTask = {
  index: number;
  data: Uint8Array;
};

type AssetCounters = {
  completed: number;
  total: number;
};

type BufferCursor = {
  readLength(): number;
  readByte(): number;
  readData(len: number): Uint8Array;
};

type LegacyWriter = {
  writeLength(len: number): void;
  writeByte(byte: number): void;
};

export async function exportModule(
  module: RisuModule,
  arg: {
    alertEnd?: boolean;
  } = {},
) {
  const alertEnd = arg.alertEnd ?? true;
  const resolvedModule = module.id
    ? ((await loadModuleById(module.id)) ?? module)
    : module;

  const char = convertModuleToCharacter(resolvedModule);
  if (!char.image) {
    const res = await fetch("/none.webp");
    const data = new Uint8Array(await res.arrayBuffer());
    char.image = await saveAsset(data);
    char.extentions ??= {};
    char.extentions["moduleNoneImage"] = true;
  }
  await exportCharacterCard(char, "charx", {
    spec: "v3",
    filenameBase: `${resolvedModule.name}.module`,
    showSuccessAlert: false,
  });
  if (alertEnd) alertNormal(m.successExport());
}

function createLegacyWriter(apb: AppendableBuffer): LegacyWriter {
  return {
    writeLength: (len: number) => {
      const lenbuf = Buffer.alloc(4);
      lenbuf.writeUInt32LE(len, 0);
      apb.append(lenbuf);
    },
    writeByte: (byte: number) => {
      //byte is 0-255
      const buf = Buffer.alloc(1);
      buf.writeUInt8(byte, 0);
      apb.append(buf);
    },
  };
}

async function writeLegacyModuleMain(
  apb: AppendableBuffer,
  writer: LegacyWriter,
  resolvedModule: RisuModule,
): Promise<void> {
  const clonedModule = safeStructuredClone(resolvedModule);
  clonedModule.assets = (clonedModule.assets ?? []).map(
    (asset): [string, string, string] => [asset[0], "", asset[2]],
  );
  const mainbuf = await encodeRPackToBytes(
    Buffer.from(
      JSON.stringify(
        {
          module: clonedModule,
          type: "risuModule",
        },
        null,
        2,
      ),
      "utf-8",
    ),
  );
  writer.writeByte(111); //magic number
  writer.writeByte(0); //version
  writer.writeLength(mainbuf.length);
  apb.append(mainbuf);
}

async function appendLegacyAssets(
  apb: AppendableBuffer,
  writer: LegacyWriter,
  assets: [string, string, string][],
): Promise<void> {
  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i];
    writer.writeByte(1); //mark as asset
    alertStore.set({
      type: "wait",
      msg: `Loading... (Adding Assets ${i} / ${assets.length})`,
    });
    const rData = await readImage(asset[1]);
    const encoded = await encodeRPackToBytes(
      Buffer.from(await compressImage(rData)),
    );
    writer.writeLength(encoded.length);
    apb.append(encoded);
  }
}

export async function exportModuleLegacy(
  module: RisuModule,
  arg: {
    alertEnd?: boolean;
    saveData?: boolean;
  } = {},
) {
  const alertEnd = arg.alertEnd ?? true;
  const saveData = arg.saveData ?? true;
  const resolvedModule = module.id
    ? ((await loadModuleById(module.id)) ?? module)
    : module;
  const apb = new AppendableBuffer();
  const writer = createLegacyWriter(apb);
  const assets = resolvedModule.assets ?? [];

  await writeLegacyModuleMain(apb, writer, resolvedModule);
  await appendLegacyAssets(apb, writer, assets);
  writer.writeByte(0); //end of file

  if (saveData) await downloadFile(resolvedModule.name + ".risum", apb.buffer);
  if (alertEnd) alertNormal(m.successExport());
  return apb.buffer;
}

function createBufferCursor(buf: Buffer): BufferCursor {
  let pos = 0;
  return {
    readLength: () => {
      const len = buf.readUInt32LE(pos);
      pos += 4;
      return len;
    },
    readByte: () => {
      const byte = buf.readUInt8(pos);
      pos += 1;
      return byte;
    },
    readData: (len: number) => {
      const data = buf.subarray(pos, pos + len);
      pos += len;
      return data;
    },
  };
}

function readAssetTasks(cursor: BufferCursor): AssetTask[] | null {
  const tasks: AssetTask[] = [];
  let i = 0;
  for (;;) {
    const mark = cursor.readByte();
    if (mark === 0) return tasks;
    if (mark !== 1) return null;
    const len = cursor.readLength();
    const data = cursor.readData(len);
    tasks.push({ index: i, data });
    i++;
  }
}

async function saveModuleAsset(
  module: RisuModule,
  task: AssetTask,
  counters: AssetCounters,
): Promise<boolean> {
  try {
    const decoded = await decodeRPackToBytes(task.data);
    const asset = module.assets?.at(task.index);
    if (!asset) {
      throw new Error(`Missing asset metadata for index ${task.index}`);
    }
    asset[1] = await saveAsset(decoded);
    counters.completed += 1;
    return true;
  } catch {
    return false;
  } finally {
    alertWait(`Loading... (Adding Assets ${counters.completed} / ${counters.total})`);
  }
}

async function runAssetTasks(
  module: RisuModule,
  tasks: AssetTask[],
  counters: AssetCounters,
): Promise<AssetTask[]> {
  if (tasks.length === 0) return [];

  const inFlight = new Set<Promise<void>>();
  const failed: AssetTask[] = [];
  const runTask = (task: AssetTask) => {
    const promise = (async () => {
      const ok = await saveModuleAsset(module, task, counters);
      if (!ok) failed.push(task);
    })();
    inFlight.add(promise);
    void promise.finally(() => inFlight.delete(promise));
  };

  for (const task of tasks) {
    while (inFlight.size >= MAX_CONCURRENT_ASSET_SAVES) {
      await Promise.race(inFlight);
    }
    runTask(task);
  }

  await Promise.all(inFlight);
  return failed;
}

function parseModuleFileMain(mainRaw: unknown): RisuModule | null {
  const parsed = moduleFileMainSchema.safeParse(mainRaw);
  if (!parsed.success) return null;
  return parseRisuModule(parsed.data.module);
}

export async function readModule(buf: Buffer): Promise<RisuModule | undefined> {
  const cursor = createBufferCursor(buf);

  if (cursor.readByte() !== 111) {
    console.error("Invalid magic number");
    void alertError(m.errors_noData());
    return;
  }
  if (cursor.readByte() !== 0) {
    //Version check
    console.error("Invalid version");
    void alertError(m.errors_noData());
    return;
  }

  const mainLen = cursor.readLength();
  const mainData = cursor.readData(mainLen);
  const mainRaw: unknown = JSON.parse(
    Buffer.from(await decodeRPackToBytes(mainData)).toString(),
  );
  const module = parseModuleFileMain(mainRaw);
  if (!module) {
    console.error("Invalid module type");
    void alertError(m.errors_noData());
    return;
  }

  const counters: AssetCounters = {
    completed: 0,
    total: module.assets?.length ?? 0,
  };
  const tasks = readAssetTasks(cursor);
  if (!tasks) {
    void alertError(m.errors_noData());
    return;
  }

  try {
    let failed = await runAssetTasks(module, tasks, counters);
    let retryCount = 0;
    while (failed.length > 0 && retryCount < MAX_RETRIES) {
      await sleep(RETRY_DELAY_MS);
      retryCount += 1;
      failed = await runAssetTasks(module, failed, counters);
    }
    if (failed.length > 0) {
      throw new Error(`Failed to save ${failed.length} assets`);
    }
  } finally {
    alertClear();
  }

  module.id = v4();
  delete module.mcp;
  if (
    module.lowLevelAccess &&
    !(await alertConfirm(m.lowLevelAccessConfirm()))
  ) {
    module.lowLevelAccess = false;
  }
  return module;
}

async function importCharxModule(
  name: string,
  fileData: Uint8Array,
): Promise<boolean> {
  try {
    const buf = Buffer.from(fileData);
    const char = await importCharacterProcess({
      name: name,
      data: buf,
      returnCharacter: true,
    });
    if (!char || typeof char === "number") {
      void alertError(m.errors_noData());
      return false;
    }
    const module = convertCharacterToModule(char);
    await installModule(module);
  } catch (error) {
    console.error(error);
    void alertError(m.errors_noData());
  }
  return true;
}

async function importRisumModule(fileData: Uint8Array): Promise<void> {
  try {
    const buf = Buffer.from(fileData);
    const module = await readModule(buf);
    if (!module) {
      void alertError(m.errors_noData());
      return;
    }
    await installModule(module);
  } catch (error) {
    console.error(error);
    void alertError(m.errors_noData());
  }
}

function createImportedLorebookModule(
  data: JsonObject,
  lorebook: loreBook[],
  fallbackDescription: string,
): RisuModule {
  return {
    name: readJsonString(data, "name") || "Imported Lorebook",
    description: readJsonString(data, "description") || fallbackDescription,
    lorebook: lorebook,
    id: v4(),
  };
}

async function importRisuModuleData(
  data: JsonObject,
): Promise<"handled" | false> {
  const name = readJsonString(data, "name");
  const id = readJsonString(data, "id");
  if (!name || !id) {
    void alertError(m.errors_noData());
    return "handled";
  }
  if (readOwnJsonValue(data, "lowLevelAccess")) {
    const conf = await alertConfirm(m.lowLevelAccessConfirm());
    if (!conf) return false;
  }
  const module = parseRisuModule({ ...data, id: v4() });
  if (!module) {
    void alertError(m.errors_noData());
    return "handled";
  }
  await installModule(module);
  return "handled";
}

async function importLorebookData(
  data: JsonObject,
  lorebook: loreBook[],
  fallbackDescription: string,
): Promise<"handled"> {
  const module = createImportedLorebookModule(
    data,
    lorebook,
    fallbackDescription,
  );
  await installModule(module);
  return "handled";
}

async function importRegexData(data: JsonObject): Promise<"handled"> {
  const regex = parseCustomScriptArray(readOwnJsonValue(data, "data")) ?? [];
  const module: RisuModule = {
    name: readJsonString(data, "name") || "Imported Regex",
    description:
      readJsonString(data, "description") || "Converted from risu regex",
    regex: regex,
    id: v4(),
  };
  await installModule(module);
  return "handled";
}

async function handleJsonImportedModule(
  importData: JsonObject,
): Promise<"handled" | "unhandled" | false> {
  const type = readJsonString(importData, "type");
  if (type === "risuModule") return await importRisuModuleData(importData);
  // importData.type === 'risu' in conflict with HypaV3 preset exports
  // difference: record vs. array
  const dataValue = readOwnJsonValue(importData, "data");
  if (type === "risu" && dataValue && Array.isArray(dataValue)) {
    const lores = parseLoreBookArray(dataValue) ?? [];
    return await importLorebookData(
      importData,
      lores,
      "Converted from risu lorebook",
    );
  }
  const entriesValue = readOwnJsonValue(importData, "entries");
  if (entriesValue) {
    const lores = convertExternalLorebookValue(entriesValue) ?? [];
    return await importLorebookData(
      importData,
      lores,
      "Converted from external lorebook",
    );
  }
  if (type === "regex" && dataValue) return await importRegexData(importData);
  return "unhandled";
}

async function importJsonModuleFile(
  fileData: Uint8Array,
): Promise<false | undefined> {
  let importData: JsonObject | null = null;
  try {
    const raw: unknown = JSON.parse(Buffer.from(fileData).toString());
    importData = parseJsonObject(raw);
  } catch (error) {
    console.error(error);
  }
  if (importData) {
    const result = await handleJsonImportedModule(importData);
    if (result === false) return false;
    if (result === "handled") return;
  }
  alertNormal(m.errors_noData());
  return;
}

export async function importModule() {
  const f = await selectSingleFile(["json", "lorebook", "risum", "charx"]);
  if (!f) return;

  const fileData = f.data;
  if (f.name.endsWith(".charx")) {
    const shouldNotify = await importCharxModule(f.name, fileData);
    if (shouldNotify) alertNormal(m.successImport());
    return;
  }
  if (f.name.endsWith(".risum")) {
    await importRisumModule(fileData);
    return;
  }
  return await importJsonModuleFile(fileData);
}
