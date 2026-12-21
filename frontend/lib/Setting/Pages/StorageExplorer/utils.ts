import { forageStorage } from "src/ts/core/globalApi.svelte";
import { NodeStorage } from "src/ts/storage/files/nodeStorage";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { SqlCharacterListItem } from "@risuai/storage-core/sqlStorage";
import type { ModuleFields } from "@risuai/protocol/domain/module.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { PersonaFields } from "@risuai/protocol/domain/persona.ts";
import * as m from "src/paraglide/messages";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type {
  AssetUsageInfo,
  AssetUsageMap,
  BotAssetItem,
  BotStorageInfo,
  FileSortType,
  ModuleStorageInfo,
  NodeStorageAssetItem,
  NodeStorageAssetDetails,
  ViewTarget,
} from "./types";

export function sortAssetFiles(
  files: NodeStorageAssetItem[],
  sortType: FileSortType,
): NodeStorageAssetItem[] {
  const list = [...files];
  switch (sortType) {
    case "size_desc":
      return list.sort((a, b) => b.size - a.size);
    case "size_asc":
      return list.sort((a, b) => a.size - b.size);
    case "name_asc":
      return list.sort((a, b) =>
        a.key.localeCompare(b.key, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      );
    case "name_desc":
      return list.sort((a, b) =>
        b.key.localeCompare(a.key, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      );
    default:
      return list;
  }
}

export function isThumbnailKey(key: string): boolean {
  return typeof key === "string" && key.startsWith("thumbnails/");
}

export function extractOriginalKeyFromThumbnail(
  thumbnailKey: string,
): string | null {
  if (
    !thumbnailKey ||
    typeof thumbnailKey !== "string" ||
    !thumbnailKey.startsWith("thumbnails/")
  ) {
    return null;
  }

  const match = thumbnailKey.match(/^thumbnails\/(.+)_\d+x\d+\.webp$/i);
  if (match) return match[1];

  return thumbnailKey.replace(/^thumbnails\//, "");
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

export function getNodeStorage(): NodeStorage {
  if (!(forageStorage.realStorage instanceof NodeStorage)) {
    throw new Error("Node storage is not available");
  }

  return forageStorage.realStorage;
}

export function generateKeyCandidates(key: string): string[] {
  if (!key || typeof key !== "string") return [];
  if (key.startsWith("assets/")) {
    const stripped = key.slice(7);
    return stripped.length > 0 ? [key, stripped] : [key];
  }
  return [key, `assets/${key}`];
}

function extractExtension(name: string): string | undefined {
  const queryIdx = name.indexOf("?");
  const clean = queryIdx >= 0 ? name.slice(0, queryIdx) : name;
  const dotIdx = clean.lastIndexOf(".");
  return dotIdx >= 0 ? clean.slice(dotIdx + 1) : undefined;
}

export async function readImageFromTarget(
  key: string,
  viewTarget: ViewTarget,
): Promise<Uint8Array | null> {
  const storage = getNodeStorage();
  const data = await storage.getItem(key, { target: viewTarget });
  return data;
}

export function isImageFile(key: string): boolean {
  return /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(key);
}

export function isAudioFile(key: string): boolean {
  return /\.(mp3|wav|ogg|flac|aac|m4a|webm)$/i.test(key);
}

export interface AnalysisResult {
  bots: BotStorageInfo[];
  modules: ModuleStorageInfo[];
  orphanAssets: NodeStorageAssetItem[];
  orphanSizeBytes: number;
  totalMissingAssets: number;
  assetUsageMap: AssetUsageMap;
}

/** Detail fields batch-loaded for characters during analysis.
 * 분석 중 캐릭터에 대해 일괄 로드되는 상세 필드입니다. */
type CharacterDetail = Pick<
  CharacterFields,
  "emotionImages" | "additionalAssets" | "ccAssets" | "gptSoVitsConfig" | "vits"
>;

/** Character list row hydrated with batch-loaded detail fields.
 * 일괄 로드된 상세 필드로 보강된 캐릭터 목록 행입니다. */
type HydratedCharacter = SqlCharacterListItem & Partial<CharacterDetail>;

/** Module row requested from the module list endpoint.
 * 모듈 목록 엔드포인트에서 요청한 모듈 행입니다. */
type ModuleListItem = Pick<
  ModuleFields,
  "name" | "assets" | "icon"
> & { id: string; position: number };

/** Persona row requested from the persona list endpoint.
 * 페르소나 목록 엔드포인트에서 요청한 페르소나 행입니다. */
type PersonaListItem = Pick<
  PersonaFields,
  "name" | "icon" | "embeddedModule"
> & { id: string; position: number };

/** Module source entry: either a stored module or a persona-embedded one.
 * 모듈 출처 항목: 저장된 모듈 또는 페르소나 내장 모듈입니다. */
type ModuleEntry = {
  module: ModuleListItem | RisuModule;
  storageId: string;
  displayName: string;
};

/** Shared mutable state threaded through the whole analysis.
 * 분석 전체에 걸쳐 전달되는 공유 가변 상태입니다. */
interface AnalysisContext {
  assetMap: Map<string, NodeStorageAssetItem>;
  assetUsageMap: AssetUsageMap;
  referencedKeys: Set<string>;
}

/** Ownership metadata recorded for every asset usage.
 * 모든 에셋 사용에 대해 기록되는 소유권 메타데이터입니다. */
interface UsageOwner {
  ownerId: string;
  ownerName: string;
  ownerType: AssetUsageInfo["ownerType"];
}

/** Input for adding one asset to a collector.
 * 컬렉터에 에셋 하나를 추가하기 위한 입력입니다. */
interface AddAssetInput {
  key: string | undefined;
  type: BotAssetItem["type"];
  label: string;
  originalName?: string;
  extension?: string;
}

/** Deduplicating asset collector bound to one owner.
 * 하나의 소유자에 바인딩된 중복 제거 에셋 컬렉터입니다. */
interface AssetCollector {
  assets: BotAssetItem[];
  add(input: AddAssetInput): string | undefined;
}

/** Resolves the effective extension of an asset from its metadata.
 * 에셋 메타데이터로부터 에셋의 유효한 확장자를 해석합니다. */
type ExtensionResolver = (
  extension: string | undefined,
  originalName: string,
) => string | undefined;

/**
 * Records one asset usage, deduplicating identical usages per key candidate.
 * 에셋 사용 하나를 기록하며, 각 키 후보별로 동일한 사용을 중복 제거합니다.
 *
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 * @param key - Referenced asset key, if any. / 참조된 에셋 키(있는 경우).
 * @param usage - Usage metadata to record. / 기록할 사용 메타데이터.
 */
function recordUsage(
  ctx: AnalysisContext,
  key: string | undefined,
  usage: AssetUsageInfo,
): void {
  if (!key) return;
  for (const candidate of generateKeyCandidates(key)) {
    const list = ctx.assetUsageMap.get(candidate) || [];
    if (
      !list.some(
        (item) =>
          item.ownerId === usage.ownerId &&
          item.originalName === usage.originalName &&
          item.assetType === usage.assetType,
      )
    ) {
      list.push(usage);
      ctx.assetUsageMap.set(candidate, list);
    }
  }
}

/** Result of matching an asset key against the asset map.
 * 에셋 키를 에셋 맵과 대조한 결과입니다. */
interface ResolvedAsset {
  matchedKey: string;
  size: number;
  exists: boolean;
}

/**
 * Resolves an asset key against the asset map and marks all of its key
 * candidates as referenced.
 * 에셋 키를 에셋 맵과 대조하고 모든 키 후보를 참조됨으로 표시합니다.
 *
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 * @param key - Asset key to resolve, if any. / 해석할 에셋 키(있는 경우).
 * @returns The resolution result, or undefined for empty keys. / 해석 결과이며, 빈 키면 undefined.
 */
function resolveAsset(
  ctx: AnalysisContext,
  key: string | undefined,
): ResolvedAsset | undefined {
  if (!key) return undefined;
  const candidates = generateKeyCandidates(key);

  let item: NodeStorageAssetItem | undefined;
  let matchedKey = key;
  for (const candidate of candidates) {
    const found = ctx.assetMap.get(candidate);
    if (found) {
      item = found;
      matchedKey = candidate;
      break;
    }
  }
  for (const candidate of candidates) ctx.referencedKeys.add(candidate);
  return { matchedKey, size: item?.size ?? 0, exists: !!item };
}

/**
 * Derives the extension of bot asset names by splitting off query strings
 * and taking the last dot segment.
 * 봇 에셋 이름의 확장자를 쿼리 문자열을 잘라내고 마지막 점 세그먼트를
 * 취하여 파생합니다.
 *
 * @param extension - Explicit extension, if provided. / 명시적 확장자(제공된 경우).
 * @param originalName - Original asset name. / 원본 에셋 이름.
 * @returns The effective extension. / 유효한 확장자.
 */
function botExtensionResolver(
  extension: string | undefined,
  originalName: string,
): string | undefined {
  if (extension) return extension;
  if (!originalName.includes(".")) return undefined;
  return originalName.split("?")[0].split(".").pop();
}

/**
 * Derives the extension of module asset names via the shared extension
 * extractor.
 * 모듈 에셋 이름의 확장자를 공용 확장자 추출기를 통해 파생합니다.
 *
 * @param extension - Explicit extension, if provided. / 명시적 확장자(제공된 경우).
 * @param originalName - Original asset name. / 원본 에셋 이름.
 * @returns The effective extension. / 유효한 확장자.
 */
function moduleExtensionResolver(
  extension: string | undefined,
  originalName: string,
): string | undefined {
  return extension || (originalName ? extractExtension(originalName) : undefined);
}

/**
 * Creates a deduplicating asset collector that records usage for its owner.
 * 소유자의 사용을 기록하는 중복 제거 에셋 컬렉터를 생성합니다.
 *
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 * @param owner - Owner metadata for recorded usages. / 기록되는 사용량의 소유자 메타데이터.
 * @param resolveExtension - Extension derivation strategy. / 확장자 파생 전략.
 * @returns The collector interface. / 컬렉터 인터페이스.
 */
function createAssetCollector(
  ctx: AnalysisContext,
  owner: UsageOwner,
  resolveExtension: ExtensionResolver,
): AssetCollector {
  const assets: BotAssetItem[] = [];
  const seenKeys = new Set<string>();

  function add(input: AddAssetInput): string | undefined {
    const resolved = resolveAsset(ctx, input.key);
    if (!resolved) return undefined;
    const { matchedKey, size, exists } = resolved;

    const effectiveOriginalName = input.originalName || input.label;
    const effectiveExt = resolveExtension(
      input.extension,
      effectiveOriginalName,
    );

    if (!seenKeys.has(matchedKey)) {
      seenKeys.add(matchedKey);
      assets.push({
        key: matchedKey,
        type: input.type,
        label: input.label,
        size,
        missing: !exists,
        originalName: effectiveOriginalName,
        extension: effectiveExt,
      });
    }

    recordUsage(ctx, input.key, {
      ownerId: owner.ownerId,
      ownerName: owner.ownerName,
      ownerType: owner.ownerType,
      originalName: effectiveOriginalName,
      assetType: input.type,
    });

    return matchedKey;
  }

  return { assets, add };
}

/**
 * Batch-loads detail fields for characters in one statement, best-effort.
 * 캐릭터의 상세 필드를 단일 문으로 최선 기준으로 일괄 로드합니다.
 *
 * @param storage - SQL storage facade. / SQL 스토리지 퍼사드.
 * @param characters - Character list rows. / 캐릭터 목록 행.
 * @returns Detail fields keyed by character ID. / 캐릭터 ID별 상세 필드.
 */
async function loadCharacterDetails(
  storage: ISqlStorage,
  characters: SqlCharacterListItem[],
): Promise<Map<string, CharacterDetail>> {
  const detailById = new Map<string, CharacterDetail>();
  if (characters.length === 0) return detailById;
  try {
    const details = await storage.character.readMany(
      characters.map((c) => c.chaId).filter(Boolean),
      [
        "emotionImages",
        "additionalAssets",
        "ccAssets",
        "gptSoVitsConfig",
        "vits",
      ],
    );
    for (const detail of details) {
      detailById.set(detail.chaId, detail);
    }
  } catch {
    // Detail loading is best-effort; analysis continues with list metadata.
  }
  return detailById;
}

/**
 * Merges batch-loaded detail fields into the character list rows.
 * 일괄 로드된 상세 필드를 캐릭터 목록 행에 병합합니다.
 *
 * @param characters - Character list rows. / 캐릭터 목록 행.
 * @param detailById - Detail fields keyed by character ID. / 캐릭터 ID별 상세 필드.
 * @returns Hydrated character rows. / 보강된 캐릭터 행.
 */
function hydrateCharacters(
  characters: SqlCharacterListItem[],
  detailById: Map<string, CharacterDetail>,
): HydratedCharacter[] {
  return characters.map((c) => {
    const detail = detailById.get(c.chaId);
    return {
      ...c,
      emotionImages: detail?.emotionImages,
      additionalAssets: detail?.additionalAssets,
      ccAssets: detail?.ccAssets,
      gptSoVitsConfig: detail?.gptSoVitsConfig,
      vits: detail?.vits,
    };
  });
}

/**
 * Collects emotion sprite assets into the collector.
 * 이모지 스프라이트 에셋을 컬렉터에 수집합니다.
 *
 * @param add - Asset add function. / 에셋 추가 함수.
 * @param emotionImages - Emotion image entries. / 이모지 이미지 항목.
 * @returns Number of collected emotion assets. / 수집된 이모지 에셋 수.
 */
function collectEmotionAssets(
  add: AssetCollector["add"],
  emotionImages: CharacterFields["emotionImages"] | undefined,
): number {
  if (!Array.isArray(emotionImages)) return 0;
  let count = 0;
  for (const emo of emotionImages) {
    if (Array.isArray(emo) && emo[1]) {
      const emoName = emo[0] || "Emotion";
      add({ key: emo[1], type: "emotion", label: emoName, originalName: emoName });
      count++;
    }
  }
  return count;
}

/**
 * Collects additional asset entries into the collector.
 * 추가 에셋 항목을 컬렉터에 수집합니다.
 *
 * @param add - Asset add function. / 에셋 추가 함수.
 * @param additionalAssets - Additional asset entries. / 추가 에셋 항목.
 * @returns Number of collected additional assets. / 수집된 추가 에셋 수.
 */
function collectAdditionalAssets(
  add: AssetCollector["add"],
  additionalAssets: CharacterFields["additionalAssets"],
): number {
  if (!Array.isArray(additionalAssets)) return 0;
  let count = 0;
  for (const extra of additionalAssets) {
    if (Array.isArray(extra) && extra[1]) {
      const origName = extra[0] || extra[2] || "Extra Asset";
      const ext = extra[2] || (extra[0] ? extractExtension(extra[0]) : undefined);
      add({
        key: extra[1],
        type: "additional",
        label: origName,
        originalName: origName,
        extension: ext,
      });
      count++;
    }
  }
  return count;
}

/**
 * Collects character card (cc) assets into the collector.
 * 캐릭터 카드(cc) 에셋을 컬렉터에 수집합니다.
 *
 * @param add - Asset add function. / 에셋 추가 함수.
 * @param ccAssets - CC asset entries. / cc 에셋 항목.
 * @returns Number of collected cc assets. / 수집된 cc 에셋 수.
 */
function collectCcAssets(
  add: AssetCollector["add"],
  ccAssets: CharacterFields["ccAssets"],
): number {
  if (!Array.isArray(ccAssets)) return 0;
  let count = 0;
  for (const cca of ccAssets) {
    if (cca.uri) {
      const origName = cca.name || cca.type || "CC Asset";
      add({
        key: cca.uri,
        type: "ccAsset",
        label: origName,
        originalName: origName,
        extension: cca.ext,
      });
      count++;
    }
  }
  return count;
}

/**
 * Collects TTS/audio assets from GPT-SoVITS and VITS configurations.
 * GPT-SoVITS 및 VITS 설정에서 TTS/오디오 에셋을 수집합니다.
 *
 * @param add - Asset add function. / 에셋 추가 함수.
 * @param gptSoVitsConfig - GPT-SoVITS configuration. / GPT-SoVITS 설정.
 * @param vits - VITS model files. / VITS 모델 파일.
 * @returns Number of collected audio assets. / 수집된 오디오 에셋 수.
 */
function collectAudioAssets(
  add: AssetCollector["add"],
  gptSoVitsConfig: CharacterFields["gptSoVitsConfig"],
  vits: CharacterFields["vits"],
): number {
  let count = 0;
  if (gptSoVitsConfig?.ref_audio_data?.assetId) {
    add({
      key: gptSoVitsConfig.ref_audio_data.assetId,
      type: "audio",
      label: "GPT-SoVITS Audio",
      originalName: "GPT-SoVITS Audio",
    });
    count++;
  }

  if (vits?.files) {
    for (const key of Object.keys(vits.files)) {
      const vitAsset = vits.files[key];
      if (vitAsset) {
        add({
          key: vitAsset,
          type: "audio",
          label: `VITS: ${key}`,
          originalName: `VITS: ${key}`,
        });
        count++;
      }
    }
  }
  return count;
}

/**
 * Builds the storage info of one character, collecting all of its assets.
 * 한 캐릭터의 저장소 정보를 구축하며 모든 에셋을 수집합니다.
 *
 * @param char - Hydrated character row. / 보강된 캐릭터 행.
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 * @returns The bot storage info. / 봇 저장소 정보.
 */
function buildBotInfo(char: HydratedCharacter, ctx: AnalysisContext): BotStorageInfo {
  const charOwnerId = char.chaId || char.name || "bot";
  const charOwnerName = char.name || "Unnamed Bot";
  const collector = createAssetCollector(
    ctx,
    {
      ownerId: charOwnerId,
      ownerName: charOwnerName,
      ownerType: "bot",
    },
    botExtensionResolver,
  );
  const { add } = collector;
  const botAssets = collector.assets;

  // Main avatar
  let avatarKey: string | undefined;
  if (char.image) {
    const avatarLabel = m.storageMainAvatar() || "Main Avatar";
    avatarKey = add({
      key: char.image,
      type: "avatar",
      label: avatarLabel,
      originalName: avatarLabel,
    });
  }

  // Emotion sprites
  const emotionsCount = collectEmotionAssets(add, char.emotionImages);

  // Additional assets
  const additionalCount = collectAdditionalAssets(add, char.additionalAssets);

  // Character Card Assets (charx)
  const ccAssetsCount = collectCcAssets(add, char.ccAssets);

  // Audio / TTS
  const audioCount = collectAudioAssets(
    add,
    char.gptSoVitsConfig,
    char.vits,
  );

  let totalSize = 0;
  let missingCount = 0;
  for (const a of botAssets) {
    totalSize += a.size;
    if (a.missing) missingCount++;
  }

  return {
    id: charOwnerId,
    name: charOwnerName,
    avatarKey: avatarKey || char.image || undefined,
    totalAssets: botAssets.length,
    totalSizeBytes: totalSize,
    assets: botAssets,
    emotionsCount,
    additionalAssetsCount: additionalCount,
    ccAssetsCount,
    audioCount,
    missingAssetsCount: missingCount,
  };
}

/**
 * Loads all stored modules by paging through the module list endpoint.
 * 모듈 목록 엔드포인트를 페이지 단위로 순회하여 모든 저장된 모듈을
 * 로드합니다.
 *
 * @param storage - SQL storage facade. / SQL 스토리지 퍼사드.
 * @returns All stored module rows. / 모든 저장된 모듈 행.
 */
async function loadStoredModules(storage: ISqlStorage): Promise<ModuleListItem[]> {
  const MODULE_PAGE_SIZE = 100;
  const storedModuleAssets: ModuleListItem[] = [];
  for (let offset = 0; ; offset += MODULE_PAGE_SIZE) {
    const page = await storage.module.list(
      { offset, limit: MODULE_PAGE_SIZE },
      "name",
      "assets",
      "icon",
    );
    for (const item of page) storedModuleAssets.push(item);
    if (page.length < MODULE_PAGE_SIZE) break;
  }
  return storedModuleAssets;
}

/**
 * Builds the module entries from stored modules and persona-embedded
 * modules.
 * 저장된 모듈과 페르소나 내장 모듈로부터 모듈 항목을 구축합니다.
 *
 * @param storage - SQL storage facade. / SQL 스토리지 퍼사드.
 * @param personaList - Persona rows with embedded modules. / 내장 모듈을 포함한 페르소나 행.
 * @returns Module entries with display metadata. / 표시 메타데이터가 포함된 모듈 항목.
 */
async function loadModuleEntries(
  storage: ISqlStorage,
  personaList: PersonaListItem[],
): Promise<ModuleEntry[]> {
  const storedModules = await loadStoredModules(storage);
  const moduleEntries: ModuleEntry[] = storedModules.map((module, index) => ({
    module,
    storageId: module.id || `module:${index}`,
    displayName: module.name,
  }));
  for (let index = 0; index < personaList.length; index++) {
    const persona = personaList[index];
    if (!persona.embeddedModule) continue;
    moduleEntries.push({
      module: persona.embeddedModule,
      storageId: `persona:${persona.id || index}:embedded`,
      displayName: `${persona.embeddedModule.name || persona.name} (${m.storageEmbeddedModule()})`,
    });
  }
  return moduleEntries;
}

/**
 * Collects module asset entries into the collector.
 * 모듈 에셋 항목을 컬렉터에 수집합니다.
 *
 * @param add - Asset add function. / 에셋 추가 함수.
 * @param assets - Module asset entries. / 모듈 에셋 항목.
 */
function collectModuleAssets(
  add: AssetCollector["add"],
  assets: [string, string, string][] | undefined,
): void {
  for (const asset of assets || []) {
    if (Array.isArray(asset) && asset[1]) {
      const origName = asset[0] || asset[2] || m.storageModuleAsset();
      const ext =
        asset[2] || (asset[0] ? extractExtension(asset[0]) : undefined);
      add({
        key: asset[1],
        type: "moduleAsset",
        label: origName,
        originalName: origName,
        extension: ext,
      });
    }
  }
}

/**
 * Builds the storage info of one module, collecting icon and asset entries.
 * 한 모듈의 저장소 정보를 구축하며 아이콘과 에셋 항목을 수집합니다.
 *
 * @param entry - Module entry with display metadata. / 표시 메타데이터가 포함된 모듈 항목.
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 * @returns The module storage info. / 모듈 저장소 정보.
 */
function buildModuleInfo(
  entry: ModuleEntry,
  ctx: AnalysisContext,
): ModuleStorageInfo {
  const { module, storageId, displayName } = entry;
  const modDisplayName = displayName || m.storageUnnamedModule();
  const collector = createAssetCollector(
    ctx,
    {
      ownerId: storageId,
      ownerName: modDisplayName,
      ownerType: "module",
    },
    moduleExtensionResolver,
  );
  const { add } = collector;
  const moduleAssets = collector.assets;

  const iconLabel = m.storageModuleIcon() || "Module Icon";
  const iconKey = add({
    key: module.icon,
    type: "moduleIcon",
    label: iconLabel,
    originalName: iconLabel,
  });

  collectModuleAssets(add, module.assets);

  let totalModuleSize = 0;
  let missingModuleCount = 0;
  for (const a of moduleAssets) {
    totalModuleSize += a.size;
    if (a.missing) missingModuleCount++;
  }

  return {
    id: storageId,
    name: modDisplayName,
    iconKey: iconKey || module.icon,
    totalAssets: moduleAssets.length,
    totalSizeBytes: totalModuleSize,
    assets: moduleAssets,
    missingAssetsCount: missingModuleCount,
  };
}

/**
 * Records usage of every persona icon.
 * 모든 페르소나 아이콘의 사용을 기록합니다.
 *
 * @param personaList - Persona rows. / 페르소나 행.
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 */
function recordPersonaIconUsage(
  personaList: PersonaListItem[],
  ctx: AnalysisContext,
): void {
  for (let index = 0; index < personaList.length; index++) {
    const persona = personaList[index];
    if (persona.icon) {
      resolveAsset(ctx, persona.icon);
      recordUsage(ctx, persona.icon, {
        ownerId: persona.id || `persona:${index}`,
        ownerName: persona.name || "Persona",
        ownerType: "persona",
        originalName: m.storagePersonaIcon() || "Persona Icon",
        assetType: "avatar",
      });
    }
  }
}

/**
 * Records usage of the global custom background setting.
 * 전역 사용자 지정 배경 설정의 사용을 기록합니다.
 *
 * @param customBackground - Configured background key, if any. / 설정된 배경 키(있는 경우).
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 */
function recordGlobalBackgroundUsage(
  customBackground: string | undefined,
  ctx: AnalysisContext,
): void {
  if (!customBackground) return;
  resolveAsset(ctx, customBackground);
  recordUsage(ctx, customBackground, {
    ownerId: "global:customBackground",
    ownerName: "Global Background",
    ownerType: "background",
    originalName: m.storageBackground() || "Background",
    assetType: "background",
  });
}

/**
 * Records usage of folder icons referenced by the character order setting.
 * 캐릭터 순서 설정이 참조하는 폴더 아이콘의 사용을 기록합니다.
 *
 * @param charOrder - Character order entries. / 캐릭터 순서 항목.
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 */
function recordFolderIconUsage(
  charOrder: (string | { id: string; name: string; imgFile?: string })[] | undefined,
  ctx: AnalysisContext,
): void {
  if (!Array.isArray(charOrder)) return;
  for (let index = 0; index < charOrder.length; index++) {
    const item = charOrder[index];
    if (typeof item === "object" && typeof item.imgFile === "string") {
      resolveAsset(ctx, item.imgFile);
      recordUsage(ctx, item.imgFile, {
        ownerId: `folder:${item.id || index}`,
        ownerName: item.name || "Folder",
        ownerType: "other",
        originalName: m.storageFolderIcon() || "Folder Icon",
        assetType: "avatar",
      });
    }
  }
}

/**
 * Reports whether an asset key is referenced by any analyzed owner.
 * 에셋 키가 분석된 모든 소유자에게 참조되는지 보고합니다.
 *
 * @param key - Asset key to check. / 확인할 에셋 키.
 * @param referencedKeys - Set of referenced key candidates. / 참조된 키 후보 집합.
 * @returns True when referenced. / 참조되면 true.
 */
function isAssetReferenced(key: string, referencedKeys: Set<string>): boolean {
  if (isThumbnailKey(key)) {
    // If it's a thumbnail, check whether its parent original asset is referenced
    const originalKey = extractOriginalKeyFromThumbnail(key);
    if (!originalKey) return false;
    return generateKeyCandidates(originalKey).some((cand) =>
      referencedKeys.has(cand),
    );
  }
  return generateKeyCandidates(key).some((cand) => referencedKeys.has(cand));
}

/**
 * Identifies assets on the viewed storage that no analyzed owner references.
 * 조회 중인 저장소에서 분석된 어떤 소유자도 참조하지 않는 에셋을
 * 식별합니다.
 *
 * @param assetDetails - Asset details of the viewed storage, if any. / 조회 중인 저장소의 에셋 상세(있는 경우).
 * @param ctx - Shared analysis context. / 공유 분석 컨텍스트.
 * @returns Orphan assets and their total size. / 고아 에셋과 그 총 크기.
 */
function collectOrphanAssets(
  assetDetails: NodeStorageAssetDetails | null,
  ctx: AnalysisContext,
): { orphans: NodeStorageAssetItem[]; orphanSize: number } {
  const orphans: NodeStorageAssetItem[] = [];
  let orphanSize = 0;
  if (!assetDetails?.assets) return { orphans, orphanSize };
  for (const asset of assetDetails.assets) {
    if (!isAssetReferenced(asset.key, ctx.referencedKeys)) {
      orphans.push(asset);
      orphanSize += asset.size;
    }
  }
  return { orphans, orphanSize };
}

/**
 * Sums the missing asset counts of all bots and modules.
 * 모든 봇과 모듈의 누락 에셋 수를 합산합니다.
 *
 * @param bots - Bot storage infos. / 봇 저장소 정보.
 * @param modules - Module storage infos. / 모듈 저장소 정보.
 * @returns Total missing asset count. / 총 누락 에셋 수.
 */
function sumMissingAssets(
  bots: BotStorageInfo[],
  modules: ModuleStorageInfo[],
): number {
  let totalMissingAssets = 0;
  for (const bot of bots) {
    totalMissingAssets += bot.missingAssetsCount;
  }
  for (const module of modules) {
    totalMissingAssets += module.missingAssetsCount;
  }
  return totalMissingAssets;
}

/**
 * Analyzes storage usage across characters, modules, personas, and settings,
 * reporting orphan assets and asset ownership.
 * 캐릭터, 모듈, 페르소나, 설정 전반의 저장소 사용량을 분석하여 고아
 * 에셋과 에셋 소유권을 보고합니다.
 *
 * @param assetMap - Assets available on the viewed storage. / 조회 중인 저장소의 사용 가능 에셋.
 * @param assetDetails - Asset details of the viewed storage, if any. / 조회 중인 저장소의 에셋 상세(있는 경우).
 * @returns The full analysis result. / 전체 분석 결과.
 */
export async function runStorageAnalysis(
  assetMap: Map<string, NodeStorageAssetItem>,
  assetDetails: NodeStorageAssetDetails | null,
): Promise<AnalysisResult> {
  const storage = await getSqlStorage();
  const ctx: AnalysisContext = {
    assetMap,
    assetUsageMap: new Map(),
    referencedKeys: new Set(),
  };

  const characterCount = await storage.character.count();
  const characters =
    characterCount > 0
      ? await storage.character.list({ offset: 0, limit: characterCount })
      : [];

  // Detail fields are loaded in one batched statement instead of being kept
  // resident in memory.
  const detailById = await loadCharacterDetails(storage, characters);
  const hydratedCharacters = hydrateCharacters(characters, detailById);

  const bots: BotStorageInfo[] = [];
  for (const char of hydratedCharacters) {
    bots.push(buildBotInfo(char, ctx));
  }

  const personaList = await storage.persona.list(
    { offset: 0, limit: 1000 },
    "name",
    "icon",
    "embeddedModule",
  );
  const moduleEntries = await loadModuleEntries(storage, personaList);
  const modules: ModuleStorageInfo[] = [];
  for (const entry of moduleEntries) {
    modules.push(buildModuleInfo(entry, ctx));
  }

  // Include persona icons
  recordPersonaIconUsage(personaList, ctx);

  const analysisSettings = await storage.setting.getMany([
    "customBackground",
    "characterOrder",
  ]);

  // Include global custom background. Persona icons are tracked above.
  recordGlobalBackgroundUsage(analysisSettings.customBackground, ctx);

  // Include character order folder icons
  recordFolderIconUsage(analysisSettings.characterOrder, ctx);

  // Identify orphan assets on currently viewed storage
  const { orphans, orphanSize } = collectOrphanAssets(assetDetails, ctx);

  return {
    bots,
    modules,
    orphanAssets: orphans,
    orphanSizeBytes: orphanSize,
    totalMissingAssets: sumMissingAssets(bots, modules),
    assetUsageMap: ctx.assetUsageMap,
  };
}