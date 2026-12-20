import { v4 as uuidv4, v4 } from "uuid";
import { language } from "src/lang";
import {
  alertConfirm,
  alertError,
  alertInput,
  alertNormal,
  alertStore,
  alertWait,
} from "../../gui/alert";
import { defaultSdDataFunc } from "../../storage/presets/presetDefaults";
import { importPreset } from "../../storage/presets/presetService";
import { decryptBuffer, selectFileByDom, sleep } from "../../util/util";
import { characterFormatUpdate } from "../operations";
import { createCharacterFromLegacy } from "../../plugins/legacyStorageBridge";
import { batchStorageNotifications } from "../../storage/sql/storageEvents.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { hasher } from "../../util/hash";
import { normalizeOnboarding } from "../onboarding";
import { readModule } from "../../process/modules/modules";
import { CharXImporter } from "../../process/files/processzip";
import { PngChunk } from "../../media/pngChunk";
import { AppendableBuffer, saveAsset } from "../../core/globalApi.svelte";
import { SettingsMenuIndex, settingsOpen } from "../../core/stores.svelte";
import { isTauri } from "../../core/platform";
import { onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { readFile } from "@tauri-apps/plugin-fs";
import { checkCharOrder } from "../order";
import { getHubResources } from "./hubApi";
import { convertCharbook, convertOffSpecCards } from "./convert";
import type { OnnxModelFiles } from "@risuai/protocol/domain/onnxModelFiles.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type {
  charBookExtensions,
  customscript,
  loreBook,
  loreSettings,
} from "@risuai/protocol/domain/database.ts";
import type { CharacterCardV3 } from "@risuai/ccardlib";
import type {
  CharacterCardV2Risu,
  OldTavernChar,
  RccCardMetaData,
} from "./types";

/**
 * Returns the zero-based list index of the most recently appended character.
 * 가장 최근에 추가된 캐릭터의 0-기반 목록 인덱스를 반환합니다.
 *
 * @returns Last character index, or `-1` when the list is empty. 마지막 캐릭터 인덱스이며 목록이 비어 있으면 `-1`입니다.
 */
async function getLastCharacterIndex(): Promise<number> {
  const sql = await getSqlStorage();
  const count = await sql.character.count();
  return count - 1;
}

async function installModuleToStorage(module: RisuModule): Promise<string> {
  const sql = await getSqlStorage();
  return batchStorageNotifications(async () => {
    const created = await sql.module.create(module.name || "Untitled Module");
    const { id: _ignoredId, ...patch } = module;
    await created.update(patch);
    const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
    if (!currentOrder.includes(created.id)) {
      await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
    }
    return created.id;
  });
}

export async function importCharacter() {
  try {
    const files = await selectFileByDom(["*"], "multiple");
    if (!files) return;

    for (const f of files) {
      await importCharacterProcess({
        name: f.name,
        data: f,
      });
      await checkCharOrder();
    }
  } catch (error) {
    alertError(error);
    return null;
  }
}

export async function importCharacterProcess<T extends boolean = false>(f: {
  name: string;
  data: Uint8Array | File | ReadableStream<Uint8Array>;
  lightningRealmImport?: boolean;
  returnCharacter?: T; //note That this option only works with v3 charx
}): Promise<T extends true ? character | number | null : number | null> {
  if (f.name.endsWith("json")) {
    if (f.data instanceof ReadableStream) return null;

    const data =
      f.data instanceof Uint8Array
        ? f.data
        : new Uint8Array(await f.data.arrayBuffer());
    const da = JSON.parse(Buffer.from(data).toString("utf-8"));
    if (await importCharacterCardSpec(da)) {
      return await getLastCharacterIndex();
    }

    if (
      (da.char_name || da.name) &&
      (da.char_persona || da.description) &&
      (da.char_greeting || da.first_mes)
    ) {
      await createCharacterFromLegacy(convertOffSpecCards(da));
      alertNormal(language.importedCharacter);
      return null;
    } else {
      alertError(language.errors.noData);
      return null;
    }
  }
  const sql = await getSqlStorage();
  const statics = (await sql.setting.get("statics")) ?? {
    messages: 0,
    imports: 0,
  };
  await sql.setting.set("statics", {
    ...statics,
    imports: statics.imports + 1,
  });

  if (
    f.name.endsWith("charx") ||
    f.name.endsWith("jpg") ||
    f.name.endsWith("jpeg")
  ) {
    console.log("reading charx");
    alertStore.set({
      type: "wait",
      msg: "Loading... (Reading)",
    });

    const importer = new CharXImporter();
    importer.alertInfo = true;
    await importer.parse(f.data);
    const cardData = importer.cardData;
    if (!cardData) {
      alertError(language.errors.noData);
      return null;
    }
    const card: CharacterCardV3 = JSON.parse(cardData);
    if (card.spec !== "chara_card_v3") {
      alertError(language.errors.noData);
      return null;
    }
    let lorebook: loreBook[] | null = null;
    if (importer.moduleData) {
      const md = await readModule(Buffer.from(importer.moduleData));
      if (md) {
        card.data.extensions ??= {};
        card.data.extensions.risuai ??= {};
        card.data.extensions.risuai.triggerscript = md.trigger ?? [];
        card.data.extensions.risuai.customScripts = md.regex ?? [];
        if (md.lorebook) lorebook = md.lorebook;
      }
    }
    await importer.done();
    const v = await importCharacterCardSpec(
      card,
      undefined,
      "normal",
      importer.assets,
      lorebook,
      f.returnCharacter,
    );
    if (f.returnCharacter) return v as any;

    return await getLastCharacterIndex();
  }

  if (!f.name.endsWith("png")) {
    alertError(language.errors.noData);
    return null;
  }

  alertStore.set({
    type: "wait",
    msg: "Loading... (Reading)",
  });
  await sleep(10);

  // const readed = PngChunk.read(img, ['chara'])?.['chara']
  let readedChara = "";
  let readedCCv3 = "";
  let img: Uint8Array | undefined = undefined;
  let pngChunks = 0;
  let readedPngChunks = 0;

  {
    let readData: File | Uint8Array | ReadableStream<Uint8Array>;
    if (f.data instanceof ReadableStream) {
      const tee = f.data.tee();
      f.data = tee[0];
      readData = tee[1];
    } else readData = f.data;

    const prereader = PngChunk.readGenerator(readData, {});

    for await (const chunk of prereader) {
      if (chunk instanceof AppendableBuffer) break;

      if (chunk.key.startsWith("chara-ext-asset_")) pngChunks++;
    }
  }

  const readGenerator = PngChunk.readGenerator(f.data, {
    returnTrimed: true,
  });
  const assets: { [key: string]: string } = {};
  let queueFetch: Promise<Response>[] = [];
  let queueFetchKey: string[] = [];
  let queueFetchData: Buffer[] = [];
  for await (const chunk of readGenerator) {
    if (!chunk) continue;

    if (chunk instanceof AppendableBuffer) {
      img = chunk.buffer;
      break;
    }
    if (chunk.key === "chara") {
      //For memory reason, limit to 5MB
      if (readedChara.length < 5 * 1024 * 1024) readedChara = chunk.value;

      continue;
    }
    if (chunk.key === "ccv3") {
      if (readedCCv3.length < 5 * 1024 * 1024) readedCCv3 = chunk.value;

      continue;
    }
    if (chunk.key.startsWith("chara-ext-asset_")) {
      const assetIndex = chunk.key
        .replace("chara-ext-asset_:", "")
        .replace("chara-ext-asset_", "");
      const assetData = Buffer.from(chunk.value, "base64");
      if (pngChunks === 0) {
        alertWait("Loading... (Loaded " + readedPngChunks + " Assets)");
      } else {
        alertStore.set({
          type: "progress",
          msg: "Loading... (Loading Assets)",
          submsg: ((readedPngChunks / pngChunks) * 100).toFixed(2),
        });
      }

      readedPngChunks++;

      const assetId = await saveAsset(assetData);
      assets[assetIndex] = assetId;
    }
  }

  if (queueFetch.length > 0) {
    const res = await Promise.all(queueFetch);
    for (let i = 0; i < res.length; i++) {
      if (res[i].status !== 200) {
        const assetId = await saveAsset(queueFetchData[i]);
        assets[queueFetchKey[i]] = assetId;
      } else {
        assets[queueFetchKey[i]] = assets[queueFetchKey[i]].replace("xid:", "");
      }
    }

    queueFetch = [];
    queueFetchKey = [];
    queueFetchData = [];
  }

  if (!readedChara && !readedCCv3) {
    alertError(language.errors.noData);
    return null;
  }

  if (readedCCv3) readedChara = readedCCv3;

  if (!img) {
    alertError(language.errors.noData);
    return null;
  }

  if (readedChara.startsWith("rcc||")) {
    const parts = readedChara.split("||");
    const type = parts[1];
    if (type === "rccv1") {
      if (parts.length !== 5) {
        alertError(language.errors.noData);
        return null;
      }
      const encrypted = Buffer.from(parts[2], "base64");
      const hashed = await hasher(encrypted);
      if (hashed !== parts[3]) {
        alertError(language.errors.noData);
        return null;
      }
      const metaData: RccCardMetaData = JSON.parse(
        Buffer.from(parts[4], "base64").toString("utf-8"),
      );
      if (metaData.usePassword) {
        const password = await alertInput(language.inputCardPassword);
        if (!password) return null;
        else {
          try {
            const decrypted = await decryptBuffer(encrypted, password);
            const charaData: CharacterCardV2Risu = JSON.parse(
              Buffer.from(decrypted).toString("utf-8"),
            );
            if (
              await importCharacterCardSpec(charaData, img, "normal", assets)
            ) {
              return await getLastCharacterIndex();
            } else throw new Error("Error while importing");
          } catch (error) {
            alertError(language.errors.wrongPassword);
            return null;
          }
        }
      } else {
        const decrypted = await decryptBuffer(encrypted, "RISU_NONE");
        try {
          const charaData: CharacterCardV2Risu = JSON.parse(
            Buffer.from(decrypted).toString("utf-8"),
          );
          if (await importCharacterCardSpec(charaData, img, "normal", assets)) {
            return await getLastCharacterIndex();
          }
        } catch (error) {
          alertError(language.errors.noData);
          return null;
        }
      }
    }
  }
  const parsed = JSON.parse(
    Buffer.from(readedChara, "base64").toString("utf-8"),
  );
  //fix readedChara version pointing number instead of string because of previous version
  if (
    typeof (parsed as CharacterCardV2Risu)?.data?.character_version === "number"
  ) {
    (parsed as CharacterCardV2Risu).data.character_version = (
      parsed as CharacterCardV2Risu
    ).data.character_version.toString();
  }

  if (parsed.spec !== "chara_card_v2" && parsed.spec !== "chara_card_v3") {
    const charaData: OldTavernChar = JSON.parse(
      Buffer.from(readedChara, "base64").toString("utf-8"),
    );
    const imgp = await saveAsset(img);
    await createCharacterFromLegacy(convertOffSpecCards(charaData, imgp));
    alertNormal(language.importedCharacter);
    return await getLastCharacterIndex();
  }
  await importCharacterCardSpec(parsed, img, "normal", assets);

  return await getLastCharacterIndex();
}

async function importFiles(paths: string[]) {
  const { convertFileSrc } = await import("@tauri-apps/api/core");
  console.log(paths);
  for (const path of paths) {
    console.log(path);
    const name = path.split(/[\\/]/).pop() ?? "";
    const controller = new AbortController();
    if (name.toLowerCase().endsWith(".charx")) {
      try {
        const response = await fetch(convertFileSrc(path), {
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          throw new Error(`Failed to read file: ${response.status}`);
        }

        await importCharacterProcess({
          name: name.toLowerCase(),
          data: response.body,
        });
      } catch (error) {
        alertError(String(error));
      }
    }
  }
}

const importQueue = Promise.resolve();

export async function enqueueFiles(paths: string[]) {
  return importQueue
    .then(() => importFiles(paths))
    .catch((error) => {
      alertError(String(error));
    });
}

export async function characterURLImport() {
  const realmPath = new URLSearchParams(location.search).get("realm");
  try {
    if (realmPath)
      void import("./hub").then(({ getRealmInfo }) => getRealmInfo(realmPath));
  } catch (error) {}

  const charPath = new URLSearchParams(location.search).get("charahub");
  try {
    if (charPath) {
      alertWait("Loading from Chub...");
      const url = new URL(location.href);
      url.searchParams.delete("charahub");
      window.history.pushState(null, "", url.toString());
      const chara = await fetch("https://api.chub.ai/api/characters/download", {
        method: "POST",
        body: JSON.stringify({
          format: "tavern",
          fullPath: charPath,
          version: "main",
        }),
        headers: {
          "content-type": "application/json",
        },
      });
      const img = new Uint8Array(await chara.arrayBuffer());
      await importCharacterProcess({
        name: "charahub.png",
        data: img,
      });
    }
  } catch (error) {
    alertError(language.errors.noData);
    return null;
  }

  const hash = location.hash;
  if (hash.startsWith("#import=")) {
    location.hash = "";
    const url = hash.replace("#import=", "");
    try {
      const res = await fetch(url, {
        method: "GET",
      });
      const data = new Uint8Array(await res.arrayBuffer());
      await importFile(getFileName(res), data);
      await checkCharOrder();
    } catch (error) {
      alertError(language.errors.noData);
      return null;
    }
  }
  if (hash.startsWith("#import_module=")) {
    const data = hash.replace("#import_module=", "");
    const importData = JSON.parse(
      Buffer.from(decodeURIComponent(data), "base64").toString("utf-8"),
    );
    importData.id = v4();

    if (importData.lowLevelAccess) {
      const conf = await alertConfirm(language.lowLevelAccessConfirm);
      if (!conf) return false;
    }
    await installModuleToStorage(importData);
    alertNormal(language.successImport);
    SettingsMenuIndex.set(14);
    settingsOpen.set(true);
    return;
  }
  if (hash.startsWith("#import_preset=")) {
    const data = hash.replace("#import_preset=", "");
    const importData = Buffer.from(decodeURIComponent(data), "base64");
    await importPreset({
      name: "imported.risupreset",
      data: importData,
    });
    SettingsMenuIndex.set(1);
    settingsOpen.set(true);
    return;
  }
  if (hash.startsWith("#share_character")) {
    const data = await fetch("/sw/share/character");
    if (data.status !== 200) return;

    const charx = new Uint8Array(await data.arrayBuffer());
    await importCharacterProcess({
      name: "shared.charx",
      data: charx,
    });
  }
  if (hash.startsWith("#share_module")) {
    const data = await fetch("/sw/share/module");
    if (data.status !== 200) return;

    const module = new Uint8Array(await data.arrayBuffer());
    const md = await readModule(Buffer.from(module));
    if (!md) {
      alertError(language.errors.noData);
      return;
    }
    md.id = v4();
    await installModuleToStorage(md);
    alertNormal(language.successImport);
    SettingsMenuIndex.set(14);
    settingsOpen.set(true);
  }
  if (hash.startsWith("#share_preset")) {
    const data = await fetch("/sw/share/preset");
    if (data.status !== 200) return;

    const preset = new Uint8Array(await data.arrayBuffer());
    await importPreset({
      name: "shared.risup",
      data: preset,
    });
    SettingsMenuIndex.set(1);
    settingsOpen.set(true);
  }
  if ("launchQueue" in window) {
    const handleFiles = async (files: FileSystemFileHandle[]) => {
      for (const f of files) {
        const file = await f.getFile();
        const data = new Uint8Array(await file.arrayBuffer());
        await importFile(f.name, data);
      }
    };
    //@ts-expect-error launchQueue is File Handling API for PWA, not yet in TypeScript's Window interface
    window.launchQueue.setConsumer((launchParams) => {
      if (launchParams.files && launchParams.files.length) {
        const files = launchParams.files as FileSystemFileHandle[];
        handleFiles(files);
      }
    });
  }

  if ("tauriOpenedFiles" in window) {
    //@ts-expect-error tauriOpenedFiles is custom Tauri property, not defined in Window interface
    const files: string[] = window.tauriOpenedFiles;
    if (files) {
      for (const file of files) {
        const data = await readFile(file);
        await importFile(file, data);
      }
    }
  }

  if (isTauri) {
    await onOpenUrl((urls) => {
      for (const url of urls) {
        const splited = url.split("/");
        const id = splited[splited.length - 1];
        const type = splited[splited.length - 2];
        switch (type) {
          case "realm": {
            void import("./hub").then(({ downloadRisuHub }) =>
              downloadRisuHub(id),
            );
          }
        }
      }
    });
  }

  async function importFile(name: string, data: Uint8Array) {
    if (
      name.endsWith(".charx") ||
      name.endsWith(".jpg") ||
      name.endsWith(".jpeg") ||
      name.endsWith(".png")
    ) {
      await importCharacterProcess({
        name: name,
        data: data,
      });
      return;
    }
    if (name.endsWith(".risupreset") || name.endsWith(".risup")) {
      await importPreset({
        name: name,
        data: data,
      });
      SettingsMenuIndex.set(1);
      settingsOpen.set(true);
      alertNormal(language.successImport);
      return;
    }
    if (name.endsWith("risum")) {
      const md = await readModule(Buffer.from(data));
      if (!md) return;
      md.id = v4();
      await installModuleToStorage(md);
      alertNormal(language.successImport);
      SettingsMenuIndex.set(14);
      settingsOpen.set(true);
      return;
    }
  }

  function getFileName(res: Response): string {
    return (
      getFromContent(res.headers.get("content-disposition")) ||
      getFromURL(res.url)
    );

    function getFromContent(contentDisposition: string | null) {
      if (!contentDisposition) return null;
      const pattern =
        /filename\*=UTF-8''([^"';\n]+)|filename[^;\n=]*=["']?([^"';\n]+)["']?/;
      const matches = contentDisposition.match(pattern);
      if (matches) {
        if (matches[1]) return decodeURIComponent(matches[1]);
        else if (matches[2]) return matches[2];
      }

      return null;
    }

    function getFromURL(url: string): string {
      try {
        const path = new URL(url).pathname;
        return path.substring(path.lastIndexOf("/") + 1);
      } catch {
        return "";
      }
    }
  }
}

export async function importCharacterCardSpec<T extends boolean = false>(
  card: CharacterCardV2Risu | CharacterCardV3,
  img?: Uint8Array,
  mode: "hub" | "normal" = "normal",
  assetDict: { [key: string]: string } = {},
  overrideLorebook: loreBook[] | null = null,
  returnValue: T = false as T,
): Promise<T extends true ? character | false : boolean> {
  if (
    !card ||
    (card.spec !== "chara_card_v2" && card.spec !== "chara_card_v3")
  ) {
    return false;
  }

  console.log(`Importing ${card.spec}, mode is ${mode}`);

  const data = card.data;
  let im = img ? await saveAsset(img) : undefined;

  const risuext = safeStructuredClone(data.extensions.risuai);
  const emotions: [string, string][] = [];
  let bias: [string, number][] = [];
  let viewScreen: "none" | "emotion" | "imggen" = "none";
  let customScripts: customscript[] = [];
  let utilityBot = false;
  let sdData = defaultSdDataFunc();
  const extAssets: [string, string, string][] = [];
  const ccAssets: {
    type: string;
    uri: string;
    name: string;
    ext: string;
  }[] = [];

  let vits: OnnxModelFiles | undefined = undefined;
  if (risuext && card.spec === "chara_card_v2") {
    if (risuext.emotions) {
      for (let i = 0; i < risuext.emotions.length; i++) {
        alertStore.set({
          type: "progress",
          msg: `Loading... (Loading Emotions)`,
          submsg: ((i / risuext.emotions.length) * 100).toFixed(2),
        });
        await sleep(10);
        if (risuext.emotions[i][1].startsWith("__asset:")) {
          const key = risuext.emotions[i][1].replace("__asset:", "");
          const imgp = assetDict[key];
          if (!imgp) {
            throw new Error(
              "Error while importing, asset " + key + " not found",
            );
          }

          emotions.push([risuext.emotions[i][0], imgp]);
          continue;
        }
        const imgp = await saveAsset(
          mode === "hub"
            ? await getHubResources(risuext.emotions[i][1])
            : Buffer.from(risuext.emotions[i][1], "base64"),
        );
        emotions.push([risuext.emotions[i][0], imgp]);
      }
    }

    if (risuext.additionalAssets) {
      for (let i = 0; i < risuext.additionalAssets.length; i++) {
        alertStore.set({
          type: "progress",
          msg: `Loading... (Loading Assets)`,
          submsg: ((i / risuext.additionalAssets.length) * 100).toFixed(2),
        });

        if (i % 100 === 0) await sleep(10);

        let fileName = "";
        if (risuext.additionalAssets[i].length >= 3) {
          fileName = risuext.additionalAssets[i][2];
        }
        if (risuext.additionalAssets[i][1].startsWith("__asset:")) {
          const key = risuext.additionalAssets[i][1].replace("__asset:", "");
          const imgp = assetDict[key];
          if (!imgp) {
            throw new Error(
              "Error while importing, asset " + key + " not found",
            );
          }

          extAssets.push([risuext.additionalAssets[i][0], imgp, fileName]);
          continue;
        }
        const imgp = await saveAsset(
          mode === "hub"
            ? await getHubResources(risuext.additionalAssets[i][1])
            : Buffer.from(risuext.additionalAssets[i][1], "base64"),
          "",
          fileName,
        );
        extAssets.push([risuext.additionalAssets[i][0], imgp, fileName]);
      }
    }

    if (risuext.vits) {
      const keys = Object.keys(risuext.vits);
      for (let i = 0; i < keys.length; i++) {
        alertStore.set({
          type: "progress",
          msg: `Loading... (Loading VITS)`,
          submsg: ((i / keys.length) * 100).toFixed(2),
        });
        await sleep(10);
        const key = keys[i];
        if (risuext.vits[key].startsWith("__asset:")) {
          const rkey = risuext.vits[key].replace("__asset:", "");
          const imgp = assetDict[rkey];
          if (!imgp) {
            throw new Error(
              "Error while importing, asset " + rkey + " not found",
            );
          }

          risuext.vits[key] = imgp;
          continue;
        }
        const imgp = await saveAsset(
          mode === "hub"
            ? await getHubResources(risuext.vits[key])
            : Buffer.from(risuext.vits[key], "base64"),
        );
        risuext.vits[key] = imgp;
      }

      if (keys.length > 0) {
        vits = {
          name: "Imported VITS",
          files: risuext.vits,
          id: uuidv4().replace(/-/g, ""),
        };
      }
    }

    if (risuext) {
      bias = risuext.bias ?? bias;
      viewScreen = risuext.viewScreen ?? viewScreen;
      customScripts = risuext.customScripts ?? customScripts;
      utilityBot = risuext.utilityBot ?? utilityBot;
      sdData = risuext.sdData ?? sdData;
    }
  }
  if (card.spec === "chara_card_v3") {
    const data = card.data; //required for type checking
    if (data.assets) {
      for (let i = 0; i < data.assets.length; i++) {
        alertStore.set({
          type: "progress",
          msg: `Loading... (Assets)`,
          submsg: ((i / data.assets.length) * 100).toFixed(2),
        });
        if (i % 100 === 0) await sleep(10);

        let fileName = "";
        let imgp = "";
        if (data.assets[i].name) fileName = data.assets[i].name;

        if (data.assets[i].uri.startsWith("__asset:")) {
          const key = data.assets[i].uri.replace("__asset:", "");
          imgp = assetDict[key];
          if (!imgp) {
            throw new Error(
              "Error while importing, asset " + key + " not found",
            );
          }
        } else if (data.assets[i].uri === "ccdefault:") imgp = im ?? "";
        else if (data.assets[i].uri.startsWith("embeded://")) {
          const key = data.assets[i].uri.replace("embeded://", "");
          imgp = assetDict[key];
          if (!imgp) {
            throw new Error(
              "Error while importing, asset " + key + " not found",
            );
          }
        } else if (data.assets[i].uri.startsWith("data:")) {
          //data uri
          const b64 = data.assets[i].uri.split(",")[1] ?? "";
          if (b64.length < 50 * 1024 * 1024) {
            imgp = await saveAsset(Buffer.from(b64, "base64"));
          } else {
            alertError("Data URI too large");
            continue;
          }
        } else continue;

        if (data.assets[i].type === "emotion") emotions.push([fileName, imgp]);
        else if (data.assets[i].type === "x-risu-asset") {
          extAssets.push([fileName, imgp, data.assets[i].ext ?? "unknown"]);
        } else if (
          data.assets[i].type === "icon" &&
          data.assets[i].name === "main"
        ) {
          im = imgp;
        } else {
          ccAssets.push({
            type: data.assets[i].type ?? "asset",
            uri: imgp,
            name: fileName,
            ext: data.assets[i].ext ?? "unknown",
          });
        }
      }
    }

    if (risuext) {
      bias = risuext.bias ?? bias;
      viewScreen = risuext.viewScreen ?? viewScreen;
      customScripts = risuext.customScripts ?? customScripts;
      utilityBot = risuext.utilityBot ?? utilityBot;
      sdData = risuext.sdData ?? sdData;
    }
  }

  if (risuext && risuext?.lowLevelAccess) {
    const conf = await alertConfirm(language.lowLevelAccessConfirm);
    if (!conf) return false;
  }
  const charbook = data.character_book;
  let lorebook: loreBook[] = overrideLorebook ?? [];
  let loresettings: undefined | loreSettings = undefined;
  let loreExt: charBookExtensions | undefined = undefined;
  if (charbook) {
    const a = convertCharbook({
      lorebook: overrideLorebook ? [] : lorebook,
      charbook,
      loresettings,
      loreExt,
    });

    if (!overrideLorebook) lorebook = a.lorebook;

    loresettings = a.loresettings;
    loreExt = a.loreExt;
  }

  const ext = safeStructuredClone(data?.extensions ?? {});

  for (const key in ext) {
    if (key === "risuai") delete ext[key];

    if (key === "depth_prompt") delete ext[key];
  }

  const char: character = {
    name: data.name ?? "",
    firstMessage: data.first_mes ?? "",
    desc: data.description ?? "",
    notes: "",
    chats: [
      {
        message: [],
        note: "",
        name: "Chat 1",
        localLore: [],
      },
    ],
    chatPage: 0,
    image: im,
    emotionImages: emotions,
    bias: bias,
    globalLore: lorebook, //lorebook
    viewScreen: viewScreen,
    chaId: uuidv4(),
    sdData: sdData,
    utilityBot: utilityBot,
    customscript: customScripts,
    exampleMessage: data.mes_example ?? "",
    creatorNotes: data.creator_notes ?? "",
    systemPrompt: data.system_prompt ?? "",
    postHistoryInstructions: "",
    alternateGreetings: data.alternate_greetings ?? [],
    tags: data.tags ?? [],
    creator: data.creator ?? "",
    characterVersion: `${data.character_version}` || "",
    personality: data.personality ?? "",
    scenario: data.scenario ?? "",
    firstMsgIndex: -1,
    removedQuotes: false,
    loreSettings: loresettings,
    loreExt: loreExt,
    additionalData: {
      tag: data.tags ?? [],
      creator: data.creator,
      character_version: data.character_version,
    },
    additionalAssets: extAssets,
    replaceGlobalNote: data.post_history_instructions ?? "",
    backgroundHTML: data?.extensions?.risuai?.backgroundHTML,
    license: data?.extensions?.risuai?.license,
    triggerscript: data?.extensions?.risuai?.triggerscript ?? [],
    private: data?.extensions?.risuai?.private ?? false,
    additionalText: data?.extensions?.risuai?.additionalText ?? "",
    virtualscript: "", //removed dude to security issue
    extentions: ext ?? {},
    largePortrait:
      data?.extensions?.risuai?.largePortrait ?? !data?.extensions?.risuai,
    lorePlus: data?.extensions?.risuai?.lorePlus ?? false,
    inlayViewScreen: data?.extensions?.risuai?.inlayViewScreen ?? false,
    newGenData: data?.extensions?.risuai?.newGenData ?? undefined,
    vits: vits,
    ttsMode: vits ? "vits" : "normal",
    imported: true,
    source: card?.data?.extensions?.risuai?.source ?? [],
    ccAssets: ccAssets,
    lowLevelAccess: risuext?.lowLevelAccess ?? false,
    defaultVariables: data?.extensions?.risuai?.defaultVariables ?? "",
    chatFolders: [],
    prebuiltAssetCommand: data?.extensions?.risuai?.prebuiltAssetCommand ?? "",
    prebuiltAssetExclude: data?.extensions?.risuai?.prebuiltAssetExclude ?? [],
    prebuiltAssetStyle: data?.extensions?.risuai?.prebuiltAssetStyle ?? "",
    customModuleToggle: data?.extensions?.risuai?.toggles ?? {},
    moduleNamespace: data?.extensions?.risuai?.moduleNamespace,
    hideChatIcon: data?.extensions?.risuai?.hideChatIcon ?? false,
    onboarding: normalizeOnboarding(data?.extensions?.risuai?.onboarding),
  };

  if (card.spec === "chara_card_v3") {
    char.group_only_greetings = card.data.group_only_greetings ?? [];
    char.nickname = card.data.nickname ?? "";
    char.source =
      card.data.source ?? card.data?.extensions?.risuai?.source ?? [];
    char.creation_date = card.data.creation_date ?? 0;
    char.modification_date = card.data.modification_date ?? 0;
  }

  if (returnValue) return char as any;

  await characterFormatUpdate(char);
  await createCharacterFromLegacy(char);
  alertNormal(language.importedCharacter);
  return true as any;
}
