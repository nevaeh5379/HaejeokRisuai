import { v4 } from "uuid";
import * as m from "src/paraglide/messages";
import {
  alertCardExport,
  alertError,
  alertNormal,
  alertStore,
  alertWait,
} from "../../gui/alert";
import { materializeChatNote } from "../../chat/authorNote";
import {
  AppendableBuffer,
  BlankWriter,
  downloadFile,
  forageStorage,
  loadAsset,
  LocalWriter,
  readImage,
  saveAsset,
  VirtualWriter,
} from "../../core/globalApi.svelte";
import { isKnownUri, sleep } from "../../util/util";
import { compressImage, getImageType } from "../../media";
import { isNodeServer } from "../../core/platform";
import { ShowRealmFrameStore } from "../../core/stores.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { loadCharacterSnapshot } from "../../plugins/legacyStorageBridge";
import { NodeStorage } from "../../storage/files/nodeStorage";
import { reencodeImage } from "../../process/files/inlays";
import { PngChunk } from "../../media/pngChunk";
import { CharXWriter } from "../../process/files/processzip";
import { exportModuleLegacy } from "../../process/modules/modules";
import { getCharXAssetDirectory } from "./assets";
import type {
  CharacterCardV3,
  LorebookEntry,
} from "@risuai/ccardlib";
import type { JsonObject } from "@risuai/protocol/json.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type {
  character,
  groupChat,
} from "@risuai/protocol/domain/legacy/character.ts";
import type { charBookEntry, CharacterCardV2Risu } from "./types";

type RisuaiV2Extensions = NonNullable<
  CharacterCardV2Risu["data"]["extensions"]["risuai"]
> & { vits: Record<string, string> };

type CharacterCardV2RisuWithExtensions = Omit<CharacterCardV2Risu, "data"> & {
  data: Omit<CharacterCardV2Risu["data"], "extensions"> & {
    extensions: Omit<
      CharacterCardV2Risu["data"]["extensions"],
      "risuai"
    > & {
      risuai: RisuaiV2Extensions;
    };
  };
};

export async function hydrateCharacterForExport(
  char: character | groupChat,
): Promise<character | groupChat> {
  if ((char as { detailsLoaded?: boolean }).detailsLoaded !== false) return char;

  if (!char.chaId) {
    throw new Error("Cannot export shallow character without an id");
  }

  const loaded = await loadCharacterSnapshot(char.chaId);
  if (!loaded) {
    throw new Error(`Failed to hydrate character before export: ${char.chaId}`);
  }

  return loaded;
}

export async function exportChar(charaID: number): Promise<string> {
  if (charaID < 0) return "";
  const sql = await getSqlStorage();
  const [item] = await sql.character.list({ offset: charaID, limit: 1 });
  if (!item) return "";

  const char = await loadCharacterSnapshot(item.chaId);
  if (!char) return "";

  if (char.type === "group") return "";

  if (!char.image) {
    const res = await fetch("/none.webp");
    const data = new Uint8Array(await res.arrayBuffer());
    char.image = await saveAsset(data);
  }

  const option = await alertCardExport();
  if (option.type === "") {
    exportCharacterCard(
      char,
      option.type2 === "json"
        ? "json"
        : option.type2 === "charx"
          ? "charx"
          : option.type2 === "charxJpeg"
            ? "charxJpeg"
            : "png",
      { spec: "v3" },
    );
  } else if (option.type === "ccv2") {
    exportCharacterCard(char, "png", { spec: "v2" });
  } else if (option.type === "realm") ShowRealmFrameStore.set("character");
  else return option.type;

  return "";
}

export async function readCardExportImage(image?: string) {
  if (image) {
    try {
      const img = await readImage(image);
      if (img?.length) return { data: img, source: image };
    } catch (e) {
      console.warn(
        "readCardExportImage: failed to read character image, falling back to none.webp",
        e,
      );
    }
  }

  const res = await fetch("/none.webp");
  if (!res.ok) {
    throw new Error(
      `Failed to load fallback character image: ${res.status} ${res.statusText}`,
    );
  }

  const fallbackImage = new Uint8Array(await res.arrayBuffer());
  if (!fallbackImage.length) {
    throw new Error("Failed to load fallback character image: empty response");
  }

  return { data: fallbackImage, source: undefined };
}

export function createBaseV2(char: character) {
  const charBook: charBookEntry[] = [];
  for (const lore of char.globalLore ?? []) {
    const ext: {
      risu_case_sensitive?: boolean;
      risu_activationPercent?: number;
      risu_loreCache?: {
        key: string;
        data: string[];
      };
    } = safeStructuredClone(lore.extentions ?? {});

    const caseSensitive = ext.risu_case_sensitive ?? false;
    ext.risu_activationPercent = lore.activationPercent;
    ext.risu_loreCache = lore.loreCache;

    charBook.push({
      keys: lore.key.split(",").map((r) => r.trim()),
      secondary_keys: lore.selective
        ? lore.secondkey.split(",").map((r) => r.trim())
        : undefined,
      content: lore.content,
      extensions: ext,
      enabled: true,
      insertion_order: lore.insertorder,
      constant: lore.alwaysActive,
      selective: lore.selective,
      name: lore.comment,
      comment: lore.comment,
      case_sensitive: caseSensitive,
      mode: lore.mode ?? "normal",
      folder: lore.folder,
    });
  }
  char.loreExt ??= {};

  char.loreExt.risu_fullWordMatching =
    char.loreSettings?.fullWordMatching ?? false;

  const card: CharacterCardV2RisuWithExtensions = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: char.name,
      description: char.desc ?? "",
      personality: char.personality ?? "",
      scenario: char.scenario ?? "",
      first_mes: char.firstMessage ?? "",
      mes_example: char.exampleMessage ?? "",
      creator_notes: char.creatorNotes ?? "",
      system_prompt: char.systemPrompt ?? "",
      post_history_instructions: char.replaceGlobalNote ?? "",
      alternate_greetings: char.alternateGreetings ?? [],
      character_book: {
        scan_depth: char.loreSettings?.scanDepth,
        token_budget: char.loreSettings?.tokenBudget,
        recursive_scanning: char.loreSettings?.recursiveScanning,
        extensions: char.loreExt ?? {},
        entries: charBook,
      },
      tags: char.tags ?? [],
      creator: char.additionalData?.creator ?? "",
      character_version: `${char.additionalData?.character_version}` || "",
      extensions: {
        risuai: {
          // emotions: char.emotionImages,
          bias: char.bias,
          viewScreen: char.viewScreen,
          customScripts: char.customscript,
          utilityBot: char.utilityBot,
          sdData: char.sdData,
          // additionalAssets: char.additionalAssets,
          backgroundHTML: char.backgroundHTML,
          license: char.license,
          triggerscript: char.triggerscript,
          additionalText: char.additionalText,
          virtualscript: "", //removed dude to security issue
          largePortrait: char.largePortrait,
          lorePlus: char.lorePlus,
          inlayViewScreen: char.inlayViewScreen,
          newGenData: char.newGenData,
          vits: {},
        },
        depth_prompt: char.depth_prompt,
      },
    },
  };

  if (char.extentions) {
    for (const key in char.extentions) {
      if (key === "risuai" || key === "depth_prompt") continue;

      (card.data.extensions as CharacterCardV2Risu["data"]["extensions"] &
        JsonObject)[key] = char.extentions[key];
    }
  }

  return card;
}

type NodeCharXExportEntry = {
  name: string;
  source?: string;
  dataBase64?: string;
};

export async function exportCharacterCardNodeStream(
  char: character,
  type: "charx" | "charxJpeg",
  options: {
    filenameBase?: string;
    showSuccessAlert?: boolean;
  } = {},
) {
  // Only the profile image is materialized; other assets remain server streams.
  const image = await readCardExportImage(char.image);
  const imageSource = image.source ?? (await saveAsset(image.data));
  const card = createBaseV3({ ...char, image: imageSource });
  const entries: NodeCharXExportEntry[] = [];
  const seenPaths = new Set<string>();
  const seenMetaPaths = new Set<string>();
  const sourcePaths = new Map<string, string>();

  const assets = card.data.assets ?? [];
  for (let index = 0; index < assets.length; index++) {
    const asset = assets[index];
    let source = asset.uri;
    if (source === "ccdefault:") source = imageSource;
    else if (isKnownUri(source)) continue;

    if (!source?.startsWith("assets/")) {
      throw new Error(`Cannot stream non-local CharX asset: ${source}`);
    }

    const existingPath = sourcePaths.get(source);
    if (existingPath) {
      asset.uri = `embeded://${existingPath}`;
      continue;
    }

    const { type, contentType } = getCharXAssetDirectory(asset);
    let name = asset.name || `asset_${index + 1}`;
    if (name.length > 100) name = name.substring(0, 100);

    const ext = asset.ext === "unknown" ? "png" : asset.ext || "png";
    const baseDir =
      asset.ext === "unknown"
        ? `assets/${type}/image`
        : `assets/${type}/${contentType}`;
    let uniqueName = name;
    let suffix = 0;
    while (seenPaths.has(`${baseDir}/${uniqueName}.${ext}`)) {
      suffix += 1;
      uniqueName = `${name}_${suffix}`;
    }
    const archivePath = `${baseDir}/${uniqueName}.${ext}`;
    seenPaths.add(archivePath);
    sourcePaths.set(source, archivePath);
    asset.uri = `embeded://${archivePath}`;
    let metaName = uniqueName;
    let metaSuffix = 0;
    while (seenMetaPaths.has(`x_meta/${metaName}.json`)) {
      metaSuffix += 1;
      metaName = `${uniqueName}_${metaSuffix}`;
    }
    const metaPath = `x_meta/${metaName}.json`;
    seenMetaPaths.add(metaPath);
    entries.push({
      name: metaPath,
      dataBase64: Buffer.from(
        JSON.stringify({
          type: contentType === "image" ? ext.toUpperCase() : "Unknown",
        }),
        "utf-8",
      ).toString("base64"),
    });
    entries.push({ name: archivePath, source });
  }

  const md: RisuModule = {
    name: `${char.name} Module`,
    description: `Module for ${char.name}`,
    id: v4(),
    trigger: card.data.extensions.risuai.triggerscript ?? [],
    regex: card.data.extensions.risuai.customScripts ?? [],
    lorebook: char.globalLore ?? [],
  };
  delete card.data.extensions.risuai.triggerscript;
  delete card.data.extensions.risuai.customScripts;
  const moduleData = await exportModuleLegacy(md, {
    alertEnd: false,
    saveData: false,
  });
  entries.push({
    name: "module.risum",
    dataBase64: Buffer.from(moduleData).toString("base64"),
  });
  entries.push({
    name: "card.json",
    dataBase64: Buffer.from(JSON.stringify(card, null, 4), "utf-8").toString(
      "base64",
    ),
  });

  alertWait("Loading... (Starting server export)");
  const storage = forageStorage.realStorage as NodeStorage;
  const auth = await storage.getCachedAuth();
  const response = await fetch("/api/charx-export/jobs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "risu-auth": auth,
    },
    body: JSON.stringify({
      filename: `${options.filenameBase ?? char.name}.${type === "charxJpeg" ? "jpeg" : "charx"}`,
      previewSource: type === "charxJpeg" ? imageSource : undefined,
      entries,
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? `CharX export failed (${response.status})`);
  }
  const body = (await response.json()) as { id?: string };
  if (!body.id) throw new Error("CharX export job has no download ID");

  const anchor = document.createElement("a");
  anchor.href = `/api/charx-export/${encodeURIComponent(body.id)}?auth=${encodeURIComponent(auth)}`;
  anchor.download = `${(options.filenameBase ?? char.name) || "character"}.${type === "charxJpeg" ? "jpeg" : "charx"}`;
  const completionResponse = fetch(
    `/api/charx-export/jobs/${encodeURIComponent(body.id)}`,
    {
      headers: { "risu-auth": auth },
    },
  );
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  alertWait("Loading... (Downloading)");
  const completed = await completionResponse;
  const completionBody = (await completed.json().catch(() => null)) as {
    status?: string;
    error?: string;
  } | null;
  if (!completed.ok || completionBody?.status !== "complete") {
    throw new Error(
      completionBody?.error ?? `CharX download failed (${completed.status})`,
    );
  }

  if (options.showSuccessAlert !== false) alertNormal(m.successExport());
}

export async function exportCharacterCard(
  char: character,
  type: "png" | "json" | "charx" | "charxJpeg" = "png",
  arg: {
    password?: string;
    writer?: LocalWriter | VirtualWriter;
    spec?: "v2" | "v3";
    filenameBase?: string;
    showSuccessAlert?: boolean;
  } = {},
) {
  if ((char as { detailsLoaded?: boolean }).detailsLoaded === false) {
    const loaded = await hydrateCharacterForExport(char);
    if (loaded !== char) Object.assign(char, safeStructuredClone(loaded));
  }
  const exportedChats = [];
  for (const chat of char.chats ?? []) {
    exportedChats.push(await materializeChatNote(chat));
  }
  char = { ...char, chats: exportedChats };
  const requestedSpec = arg.spec ?? "v2";
  if (
    (type === "charx" || type === "charxJpeg") &&
    requestedSpec === "v3" &&
    !arg.writer &&
    isNodeServer
  ) {
    try {
      await forageStorage.Init();
      if (!(forageStorage.realStorage instanceof NodeStorage)) {
        throw new Error("Node CharX export requires NodeStorage");
      }

      await exportCharacterCardNodeStream(char, type, {
        filenameBase: arg.filenameBase,
        showSuccessAlert: arg.showSuccessAlert,
      });
    } catch (error) {
      alertError(error);
    }
    return;
  }
  let img = (await readCardExportImage(char.image)).data;
  const spec: "v2" | "v3" = requestedSpec; //backward compatibility
  try {
    img = type === "png" ? await reencodeImage(img) : img;
    const localWriter = arg.writer ?? new LocalWriter();
    if (!arg.writer && type !== "json") {
      const nameExt = {
        png: ["Image File", "png"],
        json: ["JSON File", "json"],
        charx: ["CharX File", "charx"],
        charxJpeg: ["CharX Embeded Jpeg", "jpeg"],
      };
      const ext = nameExt[type];
      await (localWriter as LocalWriter).init(arg.filenameBase ?? ext[0], [
        ext[1],
      ]);
    }
    const writer =
      type === "charx" || type === "charxJpeg"
        ? new CharXWriter(localWriter)
        : type === "json"
          ? new BlankWriter()
          : new PngChunk.streamWriter(img, localWriter);
    await writer.init();
    if (writer instanceof CharXWriter && type === "charxJpeg") {
      await writer.writeJpeg(img);
    }

    let assetIndex = 0;
    if (spec === "v2") {
      const card = await createBaseV2(char);
      if (
        card.data.extensions.risuai.emotions &&
        card.data.extensions.risuai.emotions.length > 0
      ) {
        for (let i = 0; i < card.data.extensions.risuai.emotions.length; i++) {
          alertStore.set({
            type: "progress",
            msg: "Loading... (Adding Emotions)",
            submsg: (
              (i / card.data.extensions.risuai.emotions.length) *
              100
            ).toFixed(2),
          });
          const key = card.data.extensions.risuai.emotions[i][1];
          const rData = await readImage(key);
          const b64encoded = Buffer.from(await compressImage(rData)).toString(
            "base64",
          );
          assetIndex++;
          card.data.extensions.risuai.emotions[i][1] = `__asset:${assetIndex}`;
          await writer.write("chara-ext-asset_:" + assetIndex, b64encoded);
        }
      }

      if (
        card.data.extensions.risuai.additionalAssets &&
        card.data.extensions.risuai.additionalAssets.length > 0
      ) {
        for (
          let i = 0;
          i < card.data.extensions.risuai.additionalAssets.length;
          i++
        ) {
          alertStore.set({
            type: "progress",
            msg: "Loading... (Adding Additional Assets)",
            submsg: (
              (i / card.data.extensions.risuai.additionalAssets.length) *
              100
            ).toFixed(2),
          });
          const key = card.data.extensions.risuai.additionalAssets[i][1];
          const rData = await readImage(key);
          const b64encoded = Buffer.from(await compressImage(rData)).toString(
            "base64",
          );
          assetIndex++;
          card.data.extensions.risuai.additionalAssets[i][1] =
            `__asset:${assetIndex}`;
          await writer.write("chara-ext-asset_:" + assetIndex, b64encoded);
        }
      }

      if (char.vits && char.ttsMode === "vits") {
        const keys = Object.keys(char.vits.files);
        for (let i = 0; i < keys.length; i++) {
          alertStore.set({
            type: "progress",
            msg: "Loading... (Adding VITS)",
            submsg: ((i / keys.length) * 100).toFixed(2),
          });
          const key = keys[i];
          const rData = await loadAsset(char.vits.files[key]);
          const b64encoded = Buffer.from(rData).toString("base64");
          assetIndex++;
          card.data.extensions.risuai.vits[key] = `__asset:${assetIndex}`;
          await writer.write("chara-ext-asset_:" + assetIndex, b64encoded);
        }
      }
      if (type === "json") {
        await downloadFile(
          `${char.name.replace(/[<>:"/\\|?*\.\,]/g, "")}_export.json`,
          Buffer.from(JSON.stringify(card, null, 4), "utf-8"),
        );
        alertNormal(m.successExport());
        return;
      }

      await sleep(10);
      alertStore.set({
        type: "wait",
        msg: "Loading... (Writing)",
      });

      await writer.write(
        "chara",
        Buffer.from(JSON.stringify(card)).toString("base64"),
      );
    } else if (spec === "v3") {
      const card = createBaseV3(char);
      const seenPaths = new Set<string>();
      if (card.data.assets && card.data.assets.length > 0) {
        for (let i = 0; i < card.data.assets.length; i++) {
          alertStore.set({
            type: "progress",
            msg: "Loading... (Adding Assets)",
            submsg: ((i / card.data.assets.length) * 100).toFixed(2),
          });
          const key = card.data.assets[i].uri;
          let rData: Uint8Array;
          if (key === "ccdefault:" && type !== "png") {
            rData = img;
          } else if (isKnownUri(key)) continue;
          else rData = await readImage(key);

          assetIndex++;
          if (type === "png") {
            const b64encoded = Buffer.from(await compressImage(rData)).toString(
              "base64",
            );
            card.data.assets[i].uri = `__asset:${assetIndex}`;
            await writer.write("chara-ext-asset_:" + assetIndex, b64encoded);
          } else if (type === "json") {
            const b64encoded = Buffer.from(await compressImage(rData)).toString(
              "base64",
            );
            card.data.assets[i].uri =
              `data:application/octet-stream;base64,${b64encoded}`;
          } else {
            let type = "other";
            let itype = "other";
            switch (card.data.assets[i].type) {
              case "emotion":
                type = "emotion";
                break;
              case "background":
                type = "background";
                break;
              case "user_icon":
                type = "user_icon";
                break;
              case "icon":
                type = "icon";
                break;
            }
            switch (card.data.assets[i].ext) {
              case "png":
              case "jpg":
              case "jpeg":
              case "gif":
              case "webp":
              case "avif":
                itype = "image";
                break;
              case "mp3":
              case "wav":
              case "ogg":
              case "flac":
                itype = "audio";
                break;
              case "mp4":
              case "webm":
              case "mov":
              case "avi":
              case "mkv":
                itype = "video";
                break;
              case "mmd":
              case "obj":
                itype = "model";
                break;
              case "safetensors":
              case "cpkt":
              case "onnx":
                itype = "ai";
                break;
              case "otf":
              case "ttf":
              case "woff":
              case "woff2":
                itype = "fonts";
                break;
              case "js":
              case "ts":
              case "lua":
                itype = "code";
            }

            let path = "";
            let name = card.data.assets[i].name || `asset_${assetIndex}`;
            if (name.length > 100) name = name.substring(0, 100);

            const ext =
              card.data.assets[i].ext === "unknown"
                ? "png"
                : card.data.assets[i].ext;
            const baseDir =
              card.data.assets[i].ext === "unknown"
                ? `assets/${type}/image`
                : `assets/${type}/${itype}`;

            // Generate unique path to avoid duplicate filenames
            let uniqueName = name;
            let suffix = 0;
            while (seenPaths.has(`${baseDir}/${uniqueName}.${ext}`)) {
              suffix++;
              uniqueName = `${name}_${suffix}`;
            }
            path = `${baseDir}/${uniqueName}.${ext}`;
            seenPaths.add(path);

            card.data.assets[i].uri = "embeded://" + path;
            const imageType = getImageType(rData);
            const metaPath = `x_meta/${uniqueName}.json`;
            if (imageType === "PNG" && writer instanceof CharXWriter) {
              const metadatas: Record<string, string> = {};
              const gen = PngChunk.readGenerator(rData);
              for await (const chunk of gen) {
                if (!chunk || chunk instanceof AppendableBuffer) continue;

                metadatas[chunk.key] = chunk.value;
              }
              if (Object.keys(metadatas).length > 0) {
                await writer.write(
                  metaPath,
                  Buffer.from(JSON.stringify(metadatas, null, 4)),
                  6,
                );
              } else {
                await writer.write(
                  metaPath,
                  Buffer.from(
                    JSON.stringify({
                      type: imageType,
                    }),
                    "utf-8",
                  ),
                  6,
                );
              }
            } else {
              await writer.write(
                metaPath,
                Buffer.from(
                  JSON.stringify({
                    type: imageType,
                  }),
                  "utf-8",
                ),
                6,
              );
            }

            await writer.write(path, Buffer.from(await compressImage(rData)));
          }
        }
      }

      if (type === "json") {
        await downloadFile(
          `${char.name.replace(/[<>:"/\\|?*\.\,]/g, "")}_export.json`,
          Buffer.from(JSON.stringify(card, null, 4), "utf-8"),
        );
        alertNormal(m.successExport());
        return;
      }

      await sleep(10);
      alertStore.set({
        type: "wait",
        msg: "Loading... (Writing)",
      });

      if (type === "charx" || type === "charxJpeg") {
        const md: RisuModule = {
          name: `${char.name} Module`,
          description: "Module for " + char.name,
          id: v4(),
          trigger: card.data.extensions.risuai.triggerscript ?? [],
          regex: card.data.extensions.risuai.customScripts ?? [],
          lorebook: char.globalLore ?? [],
        };
        delete card.data.extensions.risuai.triggerscript;
        delete card.data.extensions.risuai.customScripts;
        await writer.write(
          "module.risum",
          await exportModuleLegacy(md, {
            alertEnd: false,
            saveData: false,
          }),
        );
        await writer.write(
          "card.json",
          Buffer.from(JSON.stringify(card, null, 4)),
        );
      } else {
        await writer.write(
          "ccv3",
          Buffer.from(JSON.stringify(card)).toString("base64"),
        );
      }
    }
    await writer.end();

    await sleep(10);

    if (!arg.writer && arg.showSuccessAlert !== false) {
      alertNormal(m.successExport());
    }
  } catch (e) {
    alertError(e);
  }
}

// Extended LorebookEntry with Risuai specific fields
type RisuLorebookEntry = LorebookEntry & {
  mode?: string;
  folder?: string;
};

export function createBaseV3(char: character) {
  const charBook: RisuLorebookEntry[] = [];
  const assets: Array<{
    type: string;
    uri: string;
    name: string;
    ext: string;
  }> = safeStructuredClone(char.ccAssets ?? []);

  if (char.additionalAssets) {
    for (const asset of char.additionalAssets) {
      assets.push({
        type: "x-risu-asset",
        uri: asset[1],
        name: asset[0],
        ext: asset[2] || "png",
      });
    }
  }

  if (char.emotionImages) {
    for (const asset of char.emotionImages) {
      assets.push({
        type: "emotion",
        uri: asset[1],
        name: asset[0],
        ext: "png",
      });
    }
  }

  if (!assets.some((asset) => asset.type === "icon" && asset.name === "main")) {
    assets.push({
      type: "icon",
      uri: "ccdefault:",
      name: "main",
      ext: "png",
    });
  }

  for (const lore of char.globalLore ?? []) {
    const ext: {
      risu_case_sensitive?: boolean;
      risu_activationPercent?: number;
      risu_loreCache?: {
        key: string;
        data: string[];
      };
    } = safeStructuredClone(lore.extentions ?? {});

    const caseSensitive = ext.risu_case_sensitive ?? false;
    ext.risu_activationPercent = lore.activationPercent;
    ext.risu_loreCache = lore.loreCache;

    charBook.push({
      ...({
        keys: lore.key.split(",").map((r) => r.trim()),
        secondary_keys: lore.selective
          ? lore.secondkey.split(",").map((r) => r.trim())
          : undefined,
        content: lore.content,
        extensions: ext,
        enabled: true,
        insertion_order: lore.insertorder,
        constant: lore.alwaysActive,
        selective: lore.selective,
        name: lore.comment,
        comment: lore.comment,
        case_sensitive: caseSensitive,
        use_regex: lore.useRegex ?? false,
      } as LorebookEntry),
      mode: lore.mode ?? "normal",
      folder: lore.folder,
    });
  }
  char.loreExt ??= {};

  char.loreExt.risu_fullWordMatching =
    char.loreSettings?.fullWordMatching ?? false;

  const card: CharacterCardV3 = {
    spec: "chara_card_v3",
    spec_version: "3.0",
    data: {
      name: char.name,
      description: char.desc ?? "",
      personality: char.personality ?? "",
      scenario: char.scenario ?? "",
      first_mes: char.firstMessage ?? "",
      mes_example: char.exampleMessage ?? "",
      creator_notes: char.creatorNotes ?? "",
      system_prompt: char.systemPrompt ?? "",
      post_history_instructions: char.replaceGlobalNote ?? "",
      alternate_greetings: char.alternateGreetings ?? [],
      character_book: {
        scan_depth: char.loreSettings?.scanDepth,
        token_budget: char.loreSettings?.tokenBudget,
        recursive_scanning: char.loreSettings?.recursiveScanning,
        extensions: char.loreExt ?? {},
        entries: charBook,
      },
      tags: char.tags ?? [],
      creator: char.additionalData?.creator ?? "",
      character_version: `${char.additionalData?.character_version}` || "",
      extensions: {
        risuai: {
          bias: char.bias,
          viewScreen: char.viewScreen,
          customScripts: char.customscript,
          utilityBot: char.utilityBot,
          sdData: char.sdData,
          backgroundHTML: char.backgroundHTML,
          license: char.license,
          triggerscript: char.triggerscript,
          additionalText: char.additionalText,
          virtualscript: "", //removed dude to security issue
          largePortrait: char.largePortrait,
          lorePlus: char.lorePlus,
          inlayViewScreen: char.inlayViewScreen,
          newGenData: char.newGenData,
          vits: {},
          lowLevelAccess: char.lowLevelAccess ?? false,
          defaultVariables: char.defaultVariables ?? "",
          prebuiltAssetCommand: char.prebuiltAssetCommand ?? "",
          prebuiltAssetExclude: char.prebuiltAssetExclude ?? [],
          prebuiltAssetStyle: char.prebuiltAssetStyle ?? "",
          toggles: char.customModuleToggle ?? "",
          moduleNamespace: char.moduleNamespace,
          hideChatIcon: char.hideChatIcon ?? false,
          onboarding: char.onboarding,
        },
        depth_prompt: char.depth_prompt,
      },
      group_only_greetings: char.group_only_greetings ?? [],
      nickname: char.nickname ?? "",
      source: char.source ?? [],
      creation_date: char.creation_date ?? 0,
      modification_date: Math.floor(Date.now() / 1000),
      assets: assets,
    },
  };

  if (char.extentions) {
    for (const key in char.extentions) {
      if (key === "risuai" || key === "depth_prompt") continue;

      card.data.extensions[key] = char.extentions[key];
    }
  }

  return card;
}
