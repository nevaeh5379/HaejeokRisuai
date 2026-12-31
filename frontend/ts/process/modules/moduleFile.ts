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
import { decodeRPack, encodeRPack } from "../../rpack/rpack_js";
import {
  convertExternalLorebookEntries,
  normalizeCustomScript,
  normalizeLoreBook,
  normalizeRisuModule,
  rawCustomScriptSchema,
  rawExternalLorebookEntrySchema,
  rawLoreBookSchema,
  rawRisuModuleSchema,
  type RawRisuModule,
} from "./moduleParsing";
import { installModule, loadModuleById } from "./moduleStorage";

const MAX_CONCURRENT_ASSET_SAVES = 10;
const RETRY_DELAY_MS = 5000;
const MAX_RETRIES = 3;

const moduleFileMainSchema = z.object({
  type: z.literal("risuModule"),
  module: rawRisuModuleSchema,
});

const importedRisuModuleSchema = rawRisuModuleSchema
  .extend({ type: z.literal("risuModule") })
  .transform((data) => ({ kind: "risuModule" as const, data }));

const importedRisuLorebookSchema = z
  .object({
    type: z.literal("risu"),
    name: z.string().optional(),
    description: z.string().optional(),
    data: z.array(rawLoreBookSchema),
  })
  .transform((data) => ({ kind: "risuLorebook" as const, data }));

const importedRegexModuleSchema = z
  .object({
    type: z.literal("regex"),
    name: z.string().optional(),
    description: z.string().optional(),
    data: z.array(rawCustomScriptSchema),
  })
  .transform((data) => ({ kind: "regex" as const, data }));

const importedExternalLorebookSchema = z
  .object({
    name: z.string().optional(),
    description: z.string().optional(),
    entries: z.record(z.string(), rawExternalLorebookEntrySchema),
  })
  .transform((data) => ({ kind: "externalLorebook" as const, data }));

const importedModuleJsonSchema = z.union([
  importedRisuModuleSchema,
  importedRisuLorebookSchema,
  importedRegexModuleSchema,
  importedExternalLorebookSchema,
]);
type ImportedModuleJson = z.infer<typeof importedModuleJsonSchema>;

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
  const mainbuf = await encodeRPack(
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
    const encoded = await encodeRPack(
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
    const decoded = await decodeRPack(task.data);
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
  const parsedMain = moduleFileMainSchema.safeParse(
    JSON.parse(Buffer.from(await decodeRPack(mainData)).toString()),
  );
  if (!parsedMain.success) {
    console.error("Invalid module type");
    void alertError(m.errors_noData());
    return;
  }
  const module = normalizeRisuModule(parsedMain.data.module);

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
  meta: { name?: string; description?: string },
  lorebook: loreBook[],
  fallbackDescription: string,
): RisuModule {
  return {
    name: meta.name || "Imported Lorebook",
    description: meta.description || fallbackDescription,
    lorebook: lorebook,
    id: v4(),
  };
}

async function importRisuModuleData(
  data: RawRisuModule,
): Promise<"handled" | false> {
  if (data.lowLevelAccess) {
    const conf = await alertConfirm(m.lowLevelAccessConfirm());
    if (!conf) return false;
  }
  await installModule(normalizeRisuModule({ ...data, id: v4() }));
  return "handled";
}

async function importLorebookData(
  meta: { name?: string; description?: string },
  lorebook: loreBook[],
  fallbackDescription: string,
): Promise<"handled"> {
  const module = createImportedLorebookModule(
    meta,
    lorebook,
    fallbackDescription,
  );
  await installModule(module);
  return "handled";
}

async function handleJsonImportedModule(
  importData: ImportedModuleJson,
): Promise<"handled" | false> {
  switch (importData.kind) {
    case "risuModule":
      return await importRisuModuleData(importData.data);
    case "risuLorebook":
      return await importLorebookData(
        importData.data,
        importData.data.data.map(normalizeLoreBook),
        "Converted from risu lorebook",
      );
    case "externalLorebook":
      return await importLorebookData(
        importData.data,
        convertExternalLorebookEntries(importData.data.entries),
        "Converted from external lorebook",
      );
    case "regex": {
      const module: RisuModule = {
        name: importData.data.name || "Imported Regex",
        description: importData.data.description || "Converted from risu regex",
        regex: importData.data.data.map(normalizeCustomScript),
        id: v4(),
      };
      await installModule(module);
      return "handled";
    }
  }
}

async function importJsonModuleFile(
  fileData: Uint8Array,
): Promise<false | undefined> {
  let importData: ImportedModuleJson | null = null;
  try {
    const parsed = importedModuleJsonSchema.safeParse(
      JSON.parse(Buffer.from(fileData).toString()),
    );
    if (parsed.success) importData = parsed.data;
  } catch (error) {
    console.error(error);
  }
  if (importData) {
    const result = await handleJsonImportedModule(importData);
    if (result === false) return false;
    return;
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
