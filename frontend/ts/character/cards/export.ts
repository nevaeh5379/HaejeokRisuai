import { v4 } from "uuid";
import { z } from "zod";
import * as m from "src/paraglide/messages";
import {
  alertCardExport,
  alertError,
  alertNormal,
  alertStore,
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
import { safeStructuredClone } from "../../util/polyfill";
import { getCharXAssetDirectory } from "./assets";
import type { CharacterCardV3 } from "@risuai/ccardlib";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type {
  character,
  groupChat,
} from "@risuai/protocol/domain/legacy/character.ts";
import {
  buildBaseV3,
  createBaseV2,
  type RisuaiV3Extensions,
} from "./exportCardBase";
import { exportCharacterCardNodeStream } from "./exportCharxNode";

export { createBaseV2, createBaseV3 } from "./exportCardBase";

/** Export file types accepted by exportCharacterCard.
 * exportCharacterCard가 허용하는 내보내기 파일 타입. */
type ExportType = "png" | "json" | "charx" | "charxJpeg";

/** Options accepted by exportCharacterCard. exportCharacterCard가 받는 옵션. */
type ExportArg = {
  password?: string;
  writer?: LocalWriter | VirtualWriter;
  spec?: "v2" | "v3";
  filenameBase?: string;
  showSuccessAlert?: boolean;
};

/** PNG stream writer instance type. PNG 스트림 라이터 인스턴스 타입. */
type PngStreamWriter = InstanceType<typeof PngChunk.streamWriter>;

/** Card writer union produced by createCardWriter.
 * createCardWriter가 생성하는 카드 라이터 유니온. */
type CardWriter = CharXWriter | BlankWriter | PngStreamWriter;

/** File type names shown by the native save dialog.
 * 네이티브 저장 대화상자에 표시되는 파일 타입 이름. */
const EXPORT_FILE_NAMES: Record<ExportType, [string, string]> = {
  png: ["Image File", "png"],
  json: ["JSON File", "json"],
  charx: ["CharX File", "charx"],
  charxJpeg: ["CharX Embeded Jpeg", "jpeg"],
};

/** Runtime schema matching the optional legacy `detailsLoaded` flag.
 * 선택적 레거시 `detailsLoaded` 플래그에 대응하는 런타임 스키마. */
const ShallowCharacterFlagSchema = z.strictObject({
  detailsLoaded: z.boolean().optional(),
});

/**
 * Checks whether a character object explicitly marks `detailsLoaded` as false.
 * 캐릭터 객체에 `detailsLoaded`가 명시적으로 false로 표시되어 있는지 확인함.
 */
function hasUnloadedDetails(char: character | groupChat): boolean {
  const parsed = ShallowCharacterFlagSchema.safeParse(char);
  return parsed.success && parsed.data.detailsLoaded === false;
}

export async function hydrateCharacterForExport(
  char: character | groupChat,
): Promise<character | groupChat> {
  if (!hasUnloadedDetails(char)) return char;

  if (!char.chaId) {
    throw new Error("Cannot export shallow character without an id");
  }

  const loaded = await loadCharacterSnapshot(char.chaId);
  if (!loaded) {
    throw new Error(
      `Failed to hydrate character before export: ${char.chaId}`,
    );
  }

  return loaded;
}

export async function readCardExportImage(image?: string) {
  if (image) {
    try {
      const img = await readImage(image);
      if (img.length) return { data: img, source: image };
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

/**
 * Maps the card export dialog's second option to an export file type.
 * 카드 내보내기 대화상자의 두 번째 옵션을 내보내기 파일 타입에 매핑함.
 */
function toCardExportFileType(
  type2: string,
): "json" | "charx" | "charxJpeg" | "png" {
  if (type2 === "json") return "json";
  if (type2 === "charx") return "charx";
  if (type2 === "charxJpeg") return "charxJpeg";
  return "png";
}

/**
 * Runs the card export dialog flow for one character, returning a realm
 * redirect when chosen.
 * 캐릭터 하나의 카드 내보내기 대화상자 흐름을 실행하며, 선택 시 realm
 * 리다이렉트를 반환함.
 */
async function runCardExportDialog(char: character): Promise<string> {
  const option = await alertCardExport();
  if (option.type === "") {
    void exportCharacterCard(
      char,
      toCardExportFileType(option.type2),
      { spec: "v3" },
    );
  } else if (option.type === "ccv2") {
    void exportCharacterCard(char, "png", { spec: "v2" });
  } else if (option.type === "realm") {
    ShowRealmFrameStore.set("character");
  } else {
    return option.type;
  }

  return "";
}

export async function exportChar(charaID: number): Promise<string> {
  if (charaID < 0) return "";
  const sql = await getSqlStorage();
  const items = await sql.character.list({ offset: charaID, limit: 1 });
  const item = items.at(0);
  if (!item) return "";

  const char = await loadCharacterSnapshot(item.chaId);
  if (!char) return "";

  if (char.type === "group") return "";

  if (!char.image) {
    const res = await fetch("/none.webp");
    const data = new Uint8Array(await res.arrayBuffer());
    char.image = await saveAsset(data);
  }

  return runCardExportDialog(char);
}

/**
 * Hydrates shallow details and materializes chat notes for export.
 * 내보내기를 위해 얕은 세부 정보를 채우고 채팅 노트를 구체화함.
 */
async function prepareCharacterForExport(char: character): Promise<character> {
  let target = char;
  if (hasUnloadedDetails(char)) {
    const loaded = await hydrateCharacterForExport(char);
    if (loaded !== char && loaded.type !== "group") {
      target = { ...char, ...safeStructuredClone(loaded) };
    }
  }
  const exportedChats: character["chats"] = [];
  for (const chat of char.chats) {
    exportedChats.push(await materializeChatNote(chat));
  }
  return { ...target, chats: exportedChats };
}

/**
 * Creates and initializes the underlying file writer for the export.
 * 내보내기용 기본 파일 라이터를 생성하고 초기화함.
 */
async function createExportWriter(
  type: ExportType,
  arg: ExportArg,
): Promise<LocalWriter | VirtualWriter> {
  if (!arg.writer && type !== "json") {
    const localWriter = new LocalWriter();
    const ext = EXPORT_FILE_NAMES[type];
    await localWriter.init(arg.filenameBase ?? ext[0], [ext[1]]);
    return localWriter;
  }
  return arg.writer ?? new LocalWriter();
}

/**
 * Wraps the file writer in the format-specific card writer.
 * 파일 라이터를 형식별 카드 라이터로 감쌉니다.
 */
function createCardWriter(
  type: ExportType,
  writerBase: LocalWriter | VirtualWriter,
  img: Uint8Array,
): CardWriter {
  if (type === "charx" || type === "charxJpeg") {
    return new CharXWriter(writerBase);
  }
  if (type === "json") return new BlankWriter();
  return new PngChunk.streamWriter(img, writerBase);
}

/**
 * Embeds each entry of a Risu v2 asset list as a numbered card chunk.
 * Risu v2 에셋 목록의 각 항목을 번호가 붙은 카드 청크로 임베드함.
 */
async function embedV2AssetList(
  writer: CardWriter,
  list: string[][],
  progressMsg: string,
  startAssetIndex: number,
): Promise<number> {
  let assetIndex = startAssetIndex;
  for (let i = 0; i < list.length; i++) {
    alertStore.set({
      type: "progress",
      msg: progressMsg,
      submsg: ((i / list.length) * 100).toFixed(2),
    });
    const key = list[i][1];
    const rData = await readImage(key);
    const b64encoded = Buffer.from(
      await compressImage(rData),
    ).toString("base64");
    assetIndex++;
    list[i][1] = `__asset:${assetIndex}`;
    await writer.write("chara-ext-asset_:" + assetIndex, b64encoded);
  }
  return assetIndex;
}

/**
 * Embeds the VITS model files as numbered card chunks.
 * VITS 모델 파일을 번호가 붙은 카드 청크로 임베드함.
 */
async function embedV2VitsFiles(
  char: character,
  writer: CardWriter,
  vits: Record<string, string>,
  startAssetIndex: number,
): Promise<number> {
  if (!char.vits || char.ttsMode !== "vits") return startAssetIndex;
  const keys = Object.keys(char.vits.files);
  let assetIndex = startAssetIndex;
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
    vits[key] = `__asset:${assetIndex}`;
    await writer.write("chara-ext-asset_:" + assetIndex, b64encoded);
  }
  return assetIndex;
}

/**
 * Downloads the card as a plain JSON file and alerts success.
 * 카드를 일반 JSON 파일로 다운로드하고 성공을 알립니다.
 */
async function downloadCardJson(char: character, card: object): Promise<void> {
  await downloadFile(
    `${char.name.replace(/[<>:"/\\|?*.,]/g, "")}_export.json`,
    Buffer.from(JSON.stringify(card, null, 4), "utf-8"),
  );
  alertNormal(m.successExport());
}

/**
 * Writes the v2 card payload, returning true when the JSON path finished.
 * v2 카드 페이로드를 기록하며 JSON 경로로 종료했으면 true를 반환함.
 */
async function writeV2Card(
  char: character,
  type: ExportType,
  writer: CardWriter,
): Promise<boolean> {
  const card = createBaseV2(char);
  const risuai = card.data.extensions.risuai;
  let assetIndex = 0;
  if (risuai.emotions && risuai.emotions.length > 0) {
    assetIndex = await embedV2AssetList(
      writer,
      risuai.emotions,
      "Loading... (Adding Emotions)",
      assetIndex,
    );
  }
  if (risuai.additionalAssets && risuai.additionalAssets.length > 0) {
    assetIndex = await embedV2AssetList(
      writer,
      risuai.additionalAssets,
      "Loading... (Adding Additional Assets)",
      assetIndex,
    );
  }
  await embedV2VitsFiles(char, writer, risuai.vits, assetIndex);

  if (type === "json") {
    await downloadCardJson(char, card);
    return true;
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
  return false;
}

/** A v3 card asset entry. v3 카드 에셋 항목. */
type V3Asset = { type: string; uri: string; name: string; ext: string };

/** Context for writing v3 card assets. v3 카드 에셋 기록 컨텍스트. */
type V3AssetContext = {
  writer: CardWriter;
  img: Uint8Array;
  type: ExportType;
  seenPaths: Set<string>;
};

/**
 * Resolves the raw bytes for one v3 asset by its URI, null to skip it.
 * 하나의 v3 에셋 URI로 원시 바이트를 확인하며, 생략할 경우 null.
 */
async function readV3AssetData(
  context: V3AssetContext,
  asset: V3Asset,
): Promise<Uint8Array | null> {
  const key = asset.uri;
  if (key === "ccdefault:" && context.type !== "png") return context.img;
  if (isKnownUri(key)) return null;
  return await readImage(key);
}

/**
 * Collects tEXt metadata chunks from a PNG image.
 * PNG 이미지에서 tEXt 메타데이터 청크를 수집함.
 */
async function collectPngTextMetadata(
  rData: Uint8Array,
): Promise<Record<string, string>> {
  const metadatas: Record<string, string> = {};
  const gen = PngChunk.readGenerator(rData);
  for await (const chunk of gen) {
    if (chunk instanceof AppendableBuffer) continue;
    metadatas[chunk.key] = chunk.value;
  }
  return metadatas;
}

/**
 * Writes the meta chunk for one CharX asset, preserving PNG metadata.
 * 하나의 CharX 에셋에 대한 메타 청크를 기록하며 PNG 메타데이터를 보존함.
 */
async function writeV3AssetMeta(
  writer: CardWriter,
  rData: Uint8Array,
  metaPath: string,
): Promise<void> {
  const imageType = getImageType(rData);
  if (writer instanceof CharXWriter) {
    if (imageType === "PNG") {
      const metadatas = await collectPngTextMetadata(rData);
      if (Object.keys(metadatas).length > 0) {
        await writer.write(
          metaPath,
          Buffer.from(JSON.stringify(metadatas, null, 4)),
          6,
        );
        return;
      }
    }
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
    return;
  }
  await writer.write(
    metaPath,
    Buffer.from(
      JSON.stringify({
        type: imageType,
      }),
      "utf-8",
    ),
  );
}

/**
 * Writes one v3 asset into the CharX archive with its meta entry.
 * 하나의 v3 에셋을 메타 엔트리와 함께 CharX 아카이브에 기록함.
 */
async function writeV3CharxAsset(
  context: V3AssetContext,
  asset: V3Asset,
  rData: Uint8Array,
  assetIndex: number,
): Promise<void> {
  const directory = getCharXAssetDirectory(asset);
  let name = asset.name || `asset_${assetIndex}`;
  if (name.length > 100) name = name.substring(0, 100);

  const ext = asset.ext === "unknown" ? "png" : asset.ext;
  const baseDir =
    asset.ext === "unknown"
      ? `assets/${directory.type}/image`
      : `assets/${directory.type}/${directory.contentType}`;

  // Generate unique path to avoid duplicate filenames
  let uniqueName = name;
  let suffix = 0;
  while (context.seenPaths.has(`${baseDir}/${uniqueName}.${ext}`)) {
    suffix++;
    uniqueName = `${name}_${suffix}`;
  }
  const path = `${baseDir}/${uniqueName}.${ext}`;
  context.seenPaths.add(path);

  asset.uri = "embeded://" + path;
  await writeV3AssetMeta(context.writer, rData, `x_meta/${uniqueName}.json`);
  await context.writer.write(path, Buffer.from(await compressImage(rData)));
}

/**
 * Exports one v3 asset into the writer, returning the updated asset index.
 * 하나의 v3 에셋을 라이터에 내보내고 갱신된 에셋 인덱스를 반환함.
 */
async function exportV3Asset(
  context: V3AssetContext,
  asset: V3Asset,
  assetIndex: number,
): Promise<number> {
  const rData = await readV3AssetData(context, asset);
  if (rData === null) return assetIndex;

  const nextIndex = assetIndex + 1;
  if (context.type === "png") {
    const b64encoded = Buffer.from(
      await compressImage(rData),
    ).toString("base64");
    asset.uri = `__asset:${nextIndex}`;
    await context.writer.write(
      "chara-ext-asset_:" + nextIndex,
      b64encoded,
    );
    return nextIndex;
  }
  if (context.type === "json") {
    const b64encoded = Buffer.from(
      await compressImage(rData),
    ).toString("base64");
    asset.uri = `data:application/octet-stream;base64,${b64encoded}`;
    return nextIndex;
  }
  await writeV3CharxAsset(context, asset, rData, nextIndex);
  return nextIndex;
}

/**
 * Writes the embedded module and card JSON for a CharX v3 export.
 * CharX v3 내보내기용 임베드 모듈과 카드 JSON을 기록함.
 */
async function writeV3CharxModuleAndCard(
  char: character,
  card: CharacterCardV3,
  risuai: RisuaiV3Extensions,
  writer: CardWriter,
): Promise<void> {
  const md: RisuModule = {
    name: `${char.name} Module`,
    description: "Module for " + char.name,
    id: v4(),
    trigger: risuai.triggerscript ?? [],
    regex: risuai.customScripts ?? [],
    lorebook: char.globalLore,
  };
  delete risuai.triggerscript;
  delete risuai.customScripts;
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
}

/**
 * Writes the v3 card payload, returning true when the JSON path finished.
 * v3 카드 페이로드를 기록하며 JSON 경로로 종료했으면 true를 반환함.
 */
async function writeV3Card(
  char: character,
  type: ExportType,
  writer: CardWriter,
  img: Uint8Array,
): Promise<boolean> {
  const { card, risuai } = buildBaseV3(char);
  const assets = card.data.assets;
  if (assets && assets.length > 0) {
    const context: V3AssetContext = {
      writer,
      img,
      type,
      seenPaths: new Set<string>(),
    };
    let assetIndex = 0;
    for (let i = 0; i < assets.length; i++) {
      alertStore.set({
        type: "progress",
        msg: "Loading... (Adding Assets)",
        submsg: ((i / assets.length) * 100).toFixed(2),
      });
      assetIndex = await exportV3Asset(context, assets[i], assetIndex);
    }
  }

  if (type === "json") {
    await downloadCardJson(char, card);
    return true;
  }

  await sleep(10);
  alertStore.set({
    type: "wait",
    msg: "Loading... (Writing)",
  });

  if (type === "charx" || type === "charxJpeg") {
    await writeV3CharxModuleAndCard(char, card, risuai, writer);
  } else {
    await writer.write(
      "ccv3",
      Buffer.from(JSON.stringify(card)).toString("base64"),
    );
  }
  return false;
}

/**
 * Shows the success alert when the export used a built-in writer.
 * 내장 라이터를 사용한 내보내기일 때 성공 알림을 표시함.
 */
function maybeAlertExportSuccess(arg: ExportArg): void {
  if (!arg.writer && arg.showSuccessAlert !== false) {
    alertNormal(m.successExport());
  }
}

/**
 * Writes the card into the chosen writer for non-node exports.
 * 노드가 아닌 내보내기에서 선택된 라이터에 카드를 기록함.
 */
async function writeCardFile(
  char: character,
  type: ExportType,
  arg: ExportArg,
): Promise<void> {
  const requestedSpec = arg.spec ?? "v2";
  let img: Uint8Array = (await readCardExportImage(char.image)).data;
  try {
    img = type === "png" ? await reencodeImage(img) : img;
    const writerBase = await createExportWriter(type, arg);
    const writer = createCardWriter(type, writerBase, img);
    await writer.init();
    if (writer instanceof CharXWriter && type === "charxJpeg") {
      await writer.writeJpeg(img);
    }

    const jsonPathFinished =
      requestedSpec === "v2"
        ? await writeV2Card(char, type, writer)
        : await writeV3Card(char, type, writer, img);
    if (jsonPathFinished) return;

    await writer.end();
    await sleep(10);
    maybeAlertExportSuccess(arg);
  } catch (e) {
    void alertError(e);
  }
}

/** True when the server-side CharX export path applies.
 * 서버 측 CharX 내보내기 경로가 적용되면 true. */
function shouldUseNodeCharx(type: ExportType, arg: ExportArg): boolean {
  const isCharx = type === "charx" || type === "charxJpeg";
  return isCharx && (arg.spec ?? "v2") === "v3" && !arg.writer && isNodeServer;
}

/**
 * Runs the server-side CharX export path, alerting on failure.
 * 서버 측 CharX 내보내기 경로를 실행하며 실패 시 알립니다.
 */
async function runNodeCharxExport(
  char: character,
  type: ExportType,
  arg: ExportArg,
): Promise<void> {
  try {
    await forageStorage.Init();
    if (!(forageStorage.realStorage instanceof NodeStorage)) {
      throw new Error("Node CharX export requires NodeStorage");
    }

    if (type === "charx" || type === "charxJpeg") {
      await exportCharacterCardNodeStream(char, type, {
        filenameBase: arg.filenameBase,
        showSuccessAlert: arg.showSuccessAlert,
      });
    }
  } catch (error) {
    void alertError(error);
  }
}

export async function exportCharacterCard(
  char: character,
  type: ExportType = "png",
  arg: ExportArg = {},
) {
  const exportTarget = await prepareCharacterForExport(char);
  if (shouldUseNodeCharx(type, arg)) {
    await runNodeCharxExport(exportTarget, type, arg);
    return;
  }

  await writeCardFile(exportTarget, type, arg);
}

