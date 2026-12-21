import { isCapacitor, isNodeServer, isTauri } from "../../../core/platform";
import {
  getImageCacheLimit,
  IMAGE_CACHE_LIMIT_KEYS,
  type ImageCacheLimitKey,
  type ImageCacheSettings,
} from "../../../memory/imageCacheLimits";
import {
  DEFAULT_CHAT_LOAD_ADDITIONAL_PAGES,
  DEFAULT_CHAT_LOAD_INITIAL_PAGES,
  normalizeChatLoadPages,
} from "../../../chat/chatLoadPages";
import { number, object, string } from "valibot";
import type {
  DatabaseSettings as Database,
  StreamingDisplayOptimizationMode,
} from "@risuai/protocol/domain/database.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import {
  defaultArray,
  defaultBoolean,
  defaultLooseObject,
  defaultNumber,
  defaultPicklist,
  defaultString,
  defaultStringArray,
  mergeDefaults,
  parseDefaults,
} from "@risuai/protocol/domain/valibotDefaults.ts";
import { applyLocalBackupPerformanceDefaults } from "../../backup/localBackupPerformance";
import { assignDefaultIfMissing } from "./normalizeUtils";

const runtimeScalarDefaults = {
  loadoutApplyOptions: defaultLooseObject({
    modules: defaultBoolean(true),
    globalVariables: defaultBoolean(true),
    preset: defaultBoolean(true),
    persona: defaultBoolean(true),
  }),
  openAIFlexProcessing: defaultBoolean(false),
  enableModuleSubModel: defaultBoolean(false),
  rememberToolUsage: defaultBoolean(true),
  simplifiedToolUse: defaultBoolean(false),
  streamGeminiThoughts: defaultBoolean(false),
  settingsCloseButtonSize: defaultNumber(24),
  hideAllImages: defaultBoolean(false),
  lowSpecMode: defaultBoolean(false),
  waitingMinigame: defaultBoolean(true),
  useLiquidLoadingSpinner: defaultBoolean(false),
  preloadRecentSessionThumbnails: defaultBoolean(false),
  blurHiddenCharacters: defaultBoolean(true),
  ImagenModel: defaultString("imagen-4.0-generate-001"),
  ImagenImageSize: defaultString("1K"),
  ImagenAspectRatio: defaultString("1:1"),
  ImagenPersonGeneration: defaultString("allow_all"),
  autoScrollToNewMessage: defaultBoolean(true),
  alwaysScrollToNewMessage: defaultBoolean(false),
  androidWidgetBotCount: defaultNumber(12),
  newMessageButtonStyle: defaultString("bottom-center"),
  generationStatsPosition: defaultPicklist(
    ["bottom-right", "bottom-left", "top-right", "top-left", "off"],
    "bottom-right",
  ),
  echoMessage: defaultString("Echo Message"),
  echoDelay: defaultNumber(0),
  createFolderOnBranch: defaultBoolean(true),
  hamburgerButtonBottom: defaultBoolean(false),
  dynamicModelRegistry: defaultBoolean(true),
  saveSignatures: defaultBoolean(false),
  keepSessionAlive: defaultPicklist(["off", "pip", "sound"], "off"),
  longPressToPopupEditor: defaultBoolean(false),
  moveInsteadOfCopyOnCMPConvert: defaultBoolean(false),
  skipSavingAssetsOnWebSync: defaultBoolean(true),
  resizeTextarea: defaultBoolean(false),
  characterFavorites: defaultStringArray(),
  characterHidden: defaultStringArray(),
};

const openAiCompatImageDefaults = {
  url: defaultString(),
  key: defaultString(),
  model: defaultString(),
  size: defaultString("1024x1024"),
  quality: defaultString("auto"),
};

const wavespeedImageDefaults = {
  key: defaultString(),
  model: defaultString(),
  loras: defaultArray(
    object({
      path: string(),
      scale: number(),
    }),
  ),
  reference_mode: defaultString(),
  reference_image: defaultString(),
  reference_base64image: defaultString(),
};

export type RuntimeValidatedDefaults = Required<
  Pick<
    Database,
    | keyof typeof runtimeScalarDefaults
    | "openaiCompatImage"
    | "wavespeedImage"
    | "chatLoadInitialPages"
    | "chatLoadAdditionalPages"
    | "localBackupDatabasePageRecords"
    | "localBackupFragmentRecords"
    | "localBackupWriterBufferKiB"
    | "localBackupProgressUpdateMs"
    | ImageCacheLimitKey
  >
>;

type RuntimeDatabaseTarget = {
  [K in keyof typeof runtimeScalarDefaults]?: unknown;
} & {
  [K in ImageCacheLimitKey]?: unknown;
} & {
  openaiCompatImage?: unknown;
  wavespeedImage?: unknown;
  chatLoadInitialPages?: unknown;
  chatLoadAdditionalPages?: unknown;
  localBackupDatabasePageRecords?: unknown;
  localBackupFragmentRecords?: unknown;
  localBackupWriterBufferKiB?: unknown;
  localBackupProgressUpdateMs?: unknown;
  customModels?: unknown;
  authRefreshes?: unknown;
  loadouts?: unknown;
  customSidebarItems?: unknown;
  coldstorage?: unknown;
  promptInfoInsideChat?: unknown;
  streamingDisplayOptimizationMode?: unknown;
  enableRisuaiProTools?: unknown;
  largeChatPerformanceMode?: unknown;
};

const runtimeScalarKeys = [
  "loadoutApplyOptions",
  "openAIFlexProcessing",
  "enableModuleSubModel",
  "rememberToolUsage",
  "simplifiedToolUse",
  "streamGeminiThoughts",
  "settingsCloseButtonSize",
  "hideAllImages",
  "lowSpecMode",
  "waitingMinigame",
  "useLiquidLoadingSpinner",
  "preloadRecentSessionThumbnails",
  "blurHiddenCharacters",
  "ImagenModel",
  "ImagenImageSize",
  "ImagenAspectRatio",
  "ImagenPersonGeneration",
  "autoScrollToNewMessage",
  "alwaysScrollToNewMessage",
  "androidWidgetBotCount",
  "newMessageButtonStyle",
  "generationStatsPosition",
  "echoMessage",
  "echoDelay",
  "createFolderOnBranch",
  "hamburgerButtonBottom",
  "dynamicModelRegistry",
  "saveSignatures",
  "keepSessionAlive",
  "longPressToPopupEditor",
  "moveInsteadOfCopyOnCMPConvert",
  "skipSavingAssetsOnWebSync",
  "resizeTextarea",
  "characterFavorites",
  "characterHidden",
] as const;

type RuntimeScalarDefaults = ReturnType<
  typeof parseDefaults<typeof runtimeScalarDefaults>
>;

function applyRuntimeScalarDefaults(
  data: RuntimeDatabaseTarget,
  parsed: RuntimeScalarDefaults,
): void {
  for (const key of runtimeScalarKeys) {
    data[key] = parsed[key];
  }
}

function normalizeChatLoadSettings(data: RuntimeDatabaseTarget): void {
  const chatLoadInitialPages = normalizeChatLoadPages(
    data.chatLoadInitialPages,
    DEFAULT_CHAT_LOAD_INITIAL_PAGES,
  );
  data.chatLoadInitialPages = chatLoadInitialPages;
  const chatLoadAdditionalPages = normalizeChatLoadPages(
    data.chatLoadAdditionalPages,
    DEFAULT_CHAT_LOAD_ADDITIONAL_PAGES,
  );
  data.chatLoadAdditionalPages = chatLoadAdditionalPages;
}

function parseStreamingDisplayMode(
  value: unknown,
): StreamingDisplayOptimizationMode | undefined {
  if (value === "off" || value === "balanced" || value === "strong") {
    return value;
  }
  return undefined;
}

function migrateStreamingDisplayMode(data: RuntimeDatabaseTarget): void {
  const legacy = parseStreamingDisplayMode(
    objectProperty(data, "largeChatPerformanceMode"),
  );
  assignDefaultIfMissing(
    data,
    "streamingDisplayOptimizationMode",
    legacy ?? "off",
  );
  Reflect.deleteProperty(data, "largeChatPerformanceMode");
}

function applyPlatformRuntimePolicy(data: RuntimeDatabaseTarget): void {
  if (!isNodeServer && !isTauri) data.promptInfoInsideChat = false;
}

function normalizeRuntimeImageCache(
  data: RuntimeDatabaseTarget,
): { [K in ImageCacheLimitKey]: number } {
  const settings: ImageCacheSettings = {};
  const lowSpecMode = objectProperty(data, "lowSpecMode");
  if (typeof lowSpecMode === "boolean") settings.lowSpecMode = lowSpecMode;
  for (const key of IMAGE_CACHE_LIMIT_KEYS) {
    const value = objectProperty(data, key);
    if (typeof value === "number") settings[key] = value;
  }
  const normalized = {
    assetCacheEntries: getImageCacheLimit(
      settings,
      "assetCacheEntries",
      isCapacitor,
    ),
    assetCacheSizeMB: getImageCacheLimit(
      settings,
      "assetCacheSizeMB",
      isCapacitor,
    ),
    thumbnailCacheEntries: getImageCacheLimit(
      settings,
      "thumbnailCacheEntries",
      isCapacitor,
    ),
    thumbnailCacheSizeMB: getImageCacheLimit(
      settings,
      "thumbnailCacheSizeMB",
      isCapacitor,
    ),
    characterImageCacheEntries: getImageCacheLimit(
      settings,
      "characterImageCacheEntries",
      isCapacitor,
    ),
    fullResolutionImageCacheEntries: getImageCacheLimit(
      settings,
      "fullResolutionImageCacheEntries",
      isCapacitor,
    ),
    chatParserCacheEntries: getImageCacheLimit(
      settings,
      "chatParserCacheEntries",
      isCapacitor,
    ),
  };
  for (const key of IMAGE_CACHE_LIMIT_KEYS) data[key] = normalized[key];
  return normalized;
}

export function normalizeRuntimeDatabaseSettings(
  data: RuntimeDatabaseTarget,
  context: { hasPlugins?: boolean } = {},
): void {
  const scalarDefaults = parseDefaults(runtimeScalarDefaults, data);
  applyRuntimeScalarDefaults(data, scalarDefaults);
  applyLocalBackupPerformanceDefaults(data);
  normalizeRuntimeImageCache(data);
  assignDefaultIfMissing(data, "customModels", []);
  assignDefaultIfMissing(data, "authRefreshes", []);
  const openaiCompatImage = mergeDefaults(
    openAiCompatImageDefaults,
    data.openaiCompatImage,
  );
  data.openaiCompatImage = openaiCompatImage;
  const wavespeedImage = mergeDefaults(
    wavespeedImageDefaults,
    data.wavespeedImage,
  );
  data.wavespeedImage = wavespeedImage;
  normalizeChatLoadSettings(data);
  migrateStreamingDisplayMode(data);
  applyPlatformRuntimePolicy(data);
  const hasPlugins = context.hasPlugins === true;
  assignDefaultIfMissing(data, "enableRisuaiProTools", hasPlugins);
  assignDefaultIfMissing(data, "loadouts", []);
  assignDefaultIfMissing(data, "customSidebarItems", []);
  assignDefaultIfMissing(data, "coldstorage", !hasPlugins);
}
