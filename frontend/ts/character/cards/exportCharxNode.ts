import { v4 } from "uuid";
import { z } from "zod";
import * as m from "src/paraglide/messages";
import { alertNormal, alertWait } from "../../gui/alert";
import {
  forageStorage,
  saveAsset,
} from "../../core/globalApi.svelte";
import { isKnownUri } from "../../util/util";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { NodeStorage } from "../../storage/files/nodeStorage";
import { exportModuleLegacy } from "../../process/modules/modules";
import { getCharXAssetDirectory } from "./assets";
import { buildBaseV3 } from "./exportCardBase";
import { readCardExportImage } from "./export";
import { readJsonResponseWithSchema } from "@risuai/protocol/boundaries/json.ts";

type NodeCharXExportEntry = {
  name: string;
  source?: string;
  dataBase64?: string;
};

/** State for building one CharX export entry list.
 * CharX 내보내기 항목 목록 하나의 빌드 상태. */
type CharXEntryBuilder = {
  entries: NodeCharXExportEntry[];
  seenPaths: Set<string>;
  seenMetaPaths: Set<string>;
  sourcePaths: Map<string, string>;
};

/** Derived archive naming data for one asset. 하나의 에셋에 대해 파생된 아카이브 이름 데이터. */
type AssetNaming = {
  name: string;
  ext: string;
  baseDir: string;
  contentType: string;
};

/** Zod schema for an error response body. 오류 응답 본문의 Zod 스키마. */
const charxErrorBodySchema = z.strictObject({
  error: z.string().nullish(),
});

/** Zod schema for a CharX export job response body. CharX 내보내기 작업 응답 본문의 Zod 스키마. */
const charxJobBodySchema = z.strictObject({
  id: z.string().nullish(),
});

/** Zod schema for a CharX export completion response body. CharX 내보내기 완료 응답 본문의 Zod 스키마. */
const charxCompletionBodySchema = z.strictObject({
  status: z.string().nullish(),
  error: z.string().nullish(),
});

/**
 * Derives the archive naming data for one card asset.
 * 카드 에셋 하나의 아카이브 이름 데이터를 파생함.
 */
function deriveAssetNaming(
  asset: { name: string; ext: string },
  index: number,
  directory: { type: string; contentType: string },
): AssetNaming {
  let name = asset.name || `asset_${index + 1}`;
  if (name.length > 100) name = name.substring(0, 100);

  const ext = asset.ext === "unknown" ? "png" : asset.ext || "png";
  const baseDir =
    asset.ext === "unknown"
      ? `assets/${directory.type}/image`
      : `assets/${directory.type}/${directory.contentType}`;
  return { name, ext, baseDir, contentType: directory.contentType };
}

/**
 * Reserves a unique archive path and its meta path in the builder.
 * 빌더에서 고유한 아카이브 경로와 메타 경로를 예약함.
 */
function reserveUniquePaths(
  builder: CharXEntryBuilder,
  naming: AssetNaming,
): { archivePath: string; metaPath: string } {
  let uniqueName = naming.name;
  let suffix = 0;
  while (builder.seenPaths.has(`${naming.baseDir}/${uniqueName}.${naming.ext}`)) {
    suffix += 1;
    uniqueName = `${naming.name}_${suffix}`;
  }
  const archivePath = `${naming.baseDir}/${uniqueName}.${naming.ext}`;
  builder.seenPaths.add(archivePath);

  let metaName = uniqueName;
  let metaSuffix = 0;
  while (builder.seenMetaPaths.has(`x_meta/${metaName}.json`)) {
    metaSuffix += 1;
    metaName = `${uniqueName}_${metaSuffix}`;
  }
  const metaPath = `x_meta/${metaName}.json`;
  builder.seenMetaPaths.add(metaPath);
  return { archivePath, metaPath };
}

/**
 * Processes one card asset into archive and meta entries, mutating its URI.
 * 카드 에셋 하나를 아카이브 및 메타 엔트리로 변환하며 URI를 변경함.
 */
function addAssetEntry(
  builder: CharXEntryBuilder,
  asset: { type: string; uri: string; name: string; ext: string },
  index: number,
  imageSource: string,
): void {
  let source = asset.uri;
  if (source === "ccdefault:") source = imageSource;
  else if (isKnownUri(source)) return;

  if (!source.startsWith("assets/")) {
    throw new Error(`Cannot stream non-local CharX asset: ${source}`);
  }

  const existingPath = builder.sourcePaths.get(source);
  if (existingPath) {
    asset.uri = `embeded://${existingPath}`;
    return;
  }

  const directory = getCharXAssetDirectory(asset);
  const naming = deriveAssetNaming(asset, index, directory);
  const { archivePath, metaPath } = reserveUniquePaths(builder, naming);
  builder.sourcePaths.set(source, archivePath);
  asset.uri = `embeded://${archivePath}`;
  builder.entries.push({
    name: metaPath,
    dataBase64: Buffer.from(
      JSON.stringify({
        type: naming.contentType === "image" ? naming.ext.toUpperCase() : "Unknown",
      }),
      "utf-8",
    ).toString("base64"),
  });
  builder.entries.push({ name: archivePath, source });
}

/** Params for starting the server-side CharX export job.
 * 서버 측 CharX 내보내기 작업의 시작 파라미터. */
type NodeCharxExportParams = {
  char: character;
  type: "charx" | "charxJpeg";
  options: { filenameBase?: string; showSuccessAlert?: boolean };
  entries: NodeCharXExportEntry[];
  imageSource: string;
};

/**
 * Starts the server-side CharX export job and triggers the browser download.
 * 서버 측 CharX 내보내기 작업을 시작하고 브라우저 다운로드를 실행함.
 */
async function startNodeCharxExport(
  params: NodeCharxExportParams,
): Promise<void> {
  const { char, type, options, entries, imageSource } = params;
  alertWait("Loading... (Starting server export)");
  const storage = forageStorage.realStorage;
  if (!(storage instanceof NodeStorage)) {
    throw new Error("Node CharX export requires NodeStorage");
  }
  const auth = await storage.getCachedAuth();
  const fileExtension = type === "charxJpeg" ? "jpeg" : "charx";
  const response = await fetch("/api/charx-export/jobs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "risu-auth": auth,
    },
    body: JSON.stringify({
      filename: `${options.filenameBase ?? char.name}.${fileExtension}`,
      previewSource: type === "charxJpeg" ? imageSource : undefined,
      entries,
    }),
  });
  if (!response.ok) {
    const parsedError = await readJsonResponseWithSchema(
      response,
      charxErrorBodySchema,
    );
    throw new Error(
      parsedError.error ?? `CharX export failed (${response.status})`,
    );
  }
  const parsedBody = await readJsonResponseWithSchema(
    response,
    charxJobBodySchema,
  );
  const jobId = parsedBody.id;
  if (!jobId) throw new Error("CharX export job has no download ID");

  await triggerCharxDownload(params, jobId, auth);
}

/**
 * Clicks the temporary download anchor and verifies the export completion.
 * 임시 다운로드 앵커를 클릭하고 내보내기 완료 상태를 검증함.
 */
async function triggerCharxDownload(
  params: NodeCharxExportParams,
  jobId: string,
  auth: string,
): Promise<void> {
  const { char, type, options } = params;
  const anchor = document.createElement("a");
  anchor.href = `/api/charx-export/${encodeURIComponent(jobId)}?auth=${encodeURIComponent(auth)}`;
  anchor.download = `${(options.filenameBase ?? char.name) || "character"}.${type === "charxJpeg" ? "jpeg" : "charx"}`;
  const completionResponse = fetch(
    `/api/charx-export/jobs/${encodeURIComponent(jobId)}`,
    {
      headers: { "risu-auth": auth },
    },
  );
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  alertWait("Loading... (Downloading)");
  const completed = await completionResponse;
  const completionBody = await readJsonResponseWithSchema(
    completed,
    charxCompletionBodySchema,
  );
  const status = completionBody.status;
  const errorMessage = completionBody.error;
  if (!completed.ok || status !== "complete") {
    throw new Error(
      errorMessage ?? `CharX download failed (${completed.status})`,
    );
  }

  if (options.showSuccessAlert !== false) alertNormal(m.successExport());
}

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
  const { card, risuai } = buildBaseV3({ ...char, image: imageSource });
  const builder: CharXEntryBuilder = {
    entries: [],
    seenPaths: new Set<string>(),
    seenMetaPaths: new Set<string>(),
    sourcePaths: new Map<string, string>(),
  };

  const assets = card.data.assets ?? [];
  for (let index = 0; index < assets.length; index++) {
    addAssetEntry(builder, assets[index], index, imageSource);
  }

  const md: RisuModule = {
    name: `${char.name} Module`,
    description: `Module for ${char.name}`,
    id: v4(),
    trigger: risuai.triggerscript ?? [],
    regex: risuai.customScripts ?? [],
    lorebook: char.globalLore,
  };
  delete risuai.triggerscript;
  delete risuai.customScripts;
  const moduleData = await exportModuleLegacy(md, {
    alertEnd: false,
    saveData: false,
  });
  builder.entries.push({
    name: "module.risum",
    dataBase64: Buffer.from(moduleData).toString("base64"),
  });
  builder.entries.push({
    name: "card.json",
    dataBase64: Buffer.from(JSON.stringify(card, null, 4), "utf-8").toString(
      "base64",
    ),
  });

  await startNodeCharxExport({
    char,
    type,
    options,
    entries: builder.entries,
    imageSource,
  });
}
