import { z } from "zod";
import { IMAGE_PROVIDER_IDS } from "@risuai/protocol/src/imageGeneration.ts";
import {
  colorSchemeSchema,
  defaultColorScheme,
} from "@risuai/protocol/domain/colorScheme.ts";
import type { DatabaseSettings } from "@risuai/protocol/domain/database.ts";
import { presetSchema } from "@risuai/protocol/domain/presetSchema.ts";
import { LLMFormat } from "../../model/types";
import { isCapacitor } from "../../core/platform";
import { getImageCacheLimit } from "../../memory/imageCacheLimits";
import {
  DEFAULT_CHAT_LOAD_ADDITIONAL_PAGES,
  DEFAULT_CHAT_LOAD_INITIAL_PAGES,
} from "../../chat/chatLoadPages";
import { DEFAULT_LOCAL_BACKUP_PERFORMANCE } from "../backup/localBackupPerformance";
import { defaultHotkeys } from "../../gui/defaulthotkeys";
import { safeStructuredClone } from "../../util/polyfill";
import { createHypaV3Preset } from "../../process/memory/hypav3Preset";
import { defaultTranslatorPrompt } from "../../translator/presets";
import { legacyCustomScriptSchema } from "./legacyEntitySchemas";
import {
  authRefreshSchema,
  blockedRealmCreatorSchema,
  comfyConfigSchema,
  customModelSchema,
  customSidebarItemSchema,
  customTextThemeSchema,
  deeplOptionsSchema,
  deeplXOptionsSchema,
  folderSchema,
  googleSchema,
  hordeConfigSchema,
  hotkeySchema,
  hypaCustomSettingsSchema,
  hypaV3PresetSchema,
  hypaV3SettingsSchema,
  loadoutApplyOptionsSchema,
  loadoutSchema,
  loreBookContainerSchema,
  naiImgConfigSchema,
  novelaiSchema,
  openaiCompatImageSchema,
  pluginSchema,
  promptDiffPrefsSchema,
  sdConfigSchema,
  staticsSchema,
  translatorPresetSchema,
  wavespeedImageSchema,
} from "./legacyDatabaseValueSchemas";

const databaseAccountSchema = z.strictObject({
  token: z.string(),
  id: z.string(),
  data: z.strictObject({
    refresh_token: z.string().optional(),
    access_token: z.string().optional(),
    expires_in: z.number().optional(),
  }),
  useSync: z.boolean().optional(),
  kei: z.boolean().optional(),
});

const defaultLoreBookContainers = () => [
  { name: "My First LoreBook", data: [] },
];

const defaultTranslatorPresets = () => [
  {
    name: "Default",
    prompt: defaultTranslatorPrompt,
    maxResponse: 1000,
  },
];

const defaultQuotesTuple: [string, string, string, string] = [
  "“",
  "”",
  "‘",
  "’",
];

const hypaV3RuntimeSettingsSchema = hypaV3SettingsSchema.omit({
  summarizationModel: true,
});

const hypaV3RuntimePresetSchema = z.strictObject({
  name: z.string().default("Default"),
  settings: hypaV3RuntimeSettingsSchema.prefault({}),
});

/**
 * Single authoritative Zod schema for `DatabaseSettings` defaults.
 * `DatabaseSettings` 기본값에 대한 단일 권위 Zod 스키마.
 */
export const databaseSettingsSchema = z.strictObject({
  ...presetSchema.shape,
  maxResponse: z.number().default(500),
  textgenWebUIStreamURL: z.string().default("wss://localhost/api/"),
  textgenWebUIBlockingURL: z.string().default("https://localhost/api/"),
  NAIappendName: z.boolean().default(true),
  repetition_penalty: z.number().default(1),
  min_p: z.number().default(0),
  top_a: z.number().default(0),
  systemContentReplacement: z.string().default("system: {{slot}}"),
  useChatIllustrations: z.boolean().default(false),
  openAIKey: z.string().default(""),
  askRemoval: z.boolean().default(true),
  jailbreakToggle: z.boolean().default(false),
  loreBookDepth: z.number().default(5),
  loreBookToken: z.number().default(800),
  cipherChat: z.boolean().default(false),
  loreBook: z.array(loreBookContainerSchema).default(defaultLoreBookContainers),
  loreBookPage: z.number().default(0),
  supaMemoryPrompt: z.string().default(""),
  additionalPrompt: z
    .string()
    .default("The assistant must act as {{char}}. user is {{user}}."),
  descriptionPrefix: z.string().default("description of {{char}}: "),
  language: z.string().default("en"),
  translator: z.string().default(""),
  plugins: z.array(pluginSchema).default(() => []),
  zoomsize: z.number().default(100),
  customBackground: z.string().default(""),
  autoTranslate: z.boolean().default(false),
  fullScreen: z.boolean().default(false),
  playMessage: z.boolean().default(false),
  iconsize: z.number().default(100),
  theme: z.string().default(""),
  uiTheme: z.enum(["default", "windows", "android"]).default("default"),
  autoHideAndroidNavigationBar: z.boolean().default(false),
  autoHideAndroidNavigationBarInSidebar: z.boolean().default(false),
  linuxWindowDecoration: z.enum(["ssd", "csd"]).default("ssd"),
  linuxCsdSidebarOpacity: z.number().default(94),
  macosSidebarTransparency: z.boolean().default(true),
  macosNativeSidebarBlur: z.boolean().default(false),
  macosSidebarOpacity: z.number().default(0),
  androidWidgetBotCount: z.number().default(12),
  emotionPrompt: z.string().default(""),
  formatversion: z.number().default(0),
  waifuWidth: z.number().default(100),
  waifuWidth2: z.number().default(100),
  sdProvider: z.literal(["", ...IMAGE_PROVIDER_IDS]).default(""),
  webUiUrl: z.string().default("http://127.0.0.1:7860/"),
  sdSteps: z.number().default(30),
  sdCFG: z.number().default(7),
  sdConfig: sdConfigSchema.prefault({}),
  NAIImgUrl: z
    .string()
    .default("https://image.novelai.net/ai/generate-image"),
  NAIApiKey: z.string().default(""),
  NAIImgModel: z.string().default("nai-diffusion-4-5-full"),
  NAII2I: z.boolean().default(false),
  NAIREF: z.boolean().default(false),
  NAIImgConfig: naiImgConfigSchema.prefault({}),
  ttsAutoSpeech: z.boolean().default(false),
  swipe: z.boolean().default(true),
  instantRemove: z.boolean().default(false),
  textTheme: z.string().default("standard"),
  customTextTheme: customTextThemeSchema.prefault({}),
  autoColorAdapt: z.boolean().default(false),
  colorAdaptEngine: z
    .enum(["oklch", "colord", "leonardo", "darkreader"])
    .default("oklch"),
  requestRetrys: z.number().default(2),
  emotionPrompt2: z.string().default(""),
  useSayNothing: z.boolean().default(true),
  didFirstSetup: z.boolean().default(false),
  showUnrecommended: z.boolean().default(false),
  elevenLabKey: z.string().default(""),
  voicevoxUrl: z.string().default(""),
  useExperimental: z.boolean().default(false),
  showMemoryLimit: z.boolean().default(false),
  roundIcons: z.boolean().default(false),
  useStreaming: z.boolean().default(false),
  supaMemoryKey: z.string().default(""),
  hypaMemoryKey: z.string().default(""),
  voyageApiKey: z.string().default(""),
  supaModelType: z.string().default("none"),
  textScreenColor: z.string().optional(),
  textBorder: z.boolean().optional(),
  textScreenRounded: z.boolean().optional(),
  textScreenBorder: z.string().optional(),
  characterOrder: z
    .array(z.union([z.string(), folderSchema]))
    .default(() => []),
  moduleOrder: z.array(z.string()).optional(),
  hordeConfig: hordeConfigSchema.prefault({}),
  novelai: novelaiSchema.prefault({}),
  globalscript: z.array(legacyCustomScriptSchema).default(() => []),
  sendWithEnter: z.boolean().default(true),
  fixedChatTextarea: z.boolean().default(false),
  clickToEdit: z.boolean().default(false),
  enableBlockPartialEdit: z.boolean().default(false),
  enableDragPartialEdit: z.boolean().default(false),
  useAutoSuggestions: z.boolean().default(false),
  claudeAPIKey: z.string().default(""),
  useChatCopy: z.boolean().default(false),
  novellistAPI: z.string().default(""),
  useAutoTranslateInput: z.boolean().default(false),
  imageCompression: z.boolean().default(true),
  account: databaseAccountSchema.optional(),
  classicMaxWidth: z.boolean().default(false),
  useChatSticker: z.boolean().default(false),
  useAdditionalAssetsPreview: z.boolean().default(false),
  usePlainFetch: z.boolean().default(false),
  hypaMemory: z.boolean().default(false),
  hypav2: z.boolean().default(false),
  memoryAlgorithmType: z.string().default("none"),
  openrouterKey: z.string().default(""),
  openrouterMiddleOut: z.boolean().default(false),
  nanogptKey: z.string().default(""),
  nanogptRequestModel: z.string().default(""),
  nanogptRequestModelName: z.string().default(""),
  nanogptProvider: z.string().default(""),
  nanogptSubRequestModel: z.string().default(""),
  nanogptSubRequestModelName: z.string().default(""),
  nanogptSubProvider: z.string().default(""),
  nanogptSubscriptionState: z.string().default(""),
  nanogptUseSubscriptionEndpoint: z.boolean().default(false),
  nanogptSubUseSubscriptionEndpoint: z.boolean().default(false),
  openrouterFallback: z.boolean().default(true),
  personaNote: z.boolean().default(false),
  assetWidth: z.number().default(-1),
  chatLimitSize: z.number().default(-1),
  animationSpeed: z.number().default(0.4),
  botSettingAtStart: z.literal(false).default(false),
  hideRealm: z.boolean().default(false),
  colorScheme: colorSchemeSchema.default(() => ({ ...defaultColorScheme })),
  colorSchemeName: z.string().default("default"),
  customColorScheme: colorSchemeSchema.default(() => ({
    ...defaultColorScheme,
  })),
  forceProxyAsOpenAI: z.boolean().optional(),
  hypaModel: z
    .enum(["custom", "ada", "openai3small", "openai3large", "voyageContext3"])
    .default("openai3small"),
  saveTime: z.number().optional(),
  mancerHeader: z.string().default(""),
  emotionProcesser: z.enum(["submodel", "embedding"]).default("submodel"),
  showMenuChatList: z.boolean().optional(),
  translatorType: z
    .enum(["google", "deepl", "none", "llm", "deeplX", "bergamot"])
    .default("google"),
  translatorInputLanguage: z.string().default("auto"),
  htmlTranslation: z.boolean().default(false),
  deeplOptions: deeplOptionsSchema.prefault({}),
  deeplXOptions: deeplXOptionsSchema.prefault({}),
  autofillRequestUrl: z.boolean().default(true),
  generationSeed: z.number().default(-1),
  newOAIHandle: z.boolean().default(true),
  gptVisionQuality: z.string().default("low"),
  reverseProxyOobaMode: z.boolean().default(false),
  huggingfaceKey: z.string().default(""),
  fishSpeechKey: z.string().default(""),
  allowAllExtentionFiles: z.boolean().optional(),
  translatorPrompt: z.string().default(defaultTranslatorPrompt),
  translatorMaxResponse: z.number().default(1000),
  translatorPresets: z
    .array(translatorPresetSchema)
    .default(defaultTranslatorPresets),
  translatorPresetId: z.number().default(0),
  google: googleSchema.prefault({}),
  mistralKey: z.string().optional(),
  chainOfThought: z.boolean().optional(),
  genTime: z.number().default(1),
  keiServerURL: z.string().default(""),
  claudeAws: z.boolean().default(false),
  lastPatchNoteCheckVersion: z.string().optional(),
  removePunctuationHypa: z.boolean().default(true),
  memoryLimitThickness: z.number().default(1),
  sideMenuRerollButton: z.boolean().optional(),
  requestInfoInsideChat: z.boolean().optional(),
  additionalParams: z.array(z.tuple([z.string(), z.string()])).default(() => []),
  applyAdditionalParamsToAll: z.boolean().default(false),
  heightMode: z.string().default("normal"),
  noWaitForTranslate: z.boolean().default(false),
  antiClaudeOverload: z.boolean().default(false),
  maxSupaChunkSize: z.number().default(1200),
  ollamaURL: z.string().default(""),
  ollamaModel: z.string().default(""),
  ollamaModelSource: z.enum(["local", "cloud"]).default("local"),
  ollamaInputMode: z.enum(["list", "manual"]).default("manual"),
  ollamaRequestFormat: z.enum(LLMFormat).default(LLMFormat.Ollama),
  ollamaApiKey: z.string().default(""),
  ollamaModelName: z.string().default(""),
  ollamaSubModel: z.string().default(""),
  ollamaSubModelName: z.string().default(""),
  ollamaCloudModel: z.string().default(""),
  ollamaCloudModelName: z.string().default(""),
  ollamaCloudSubModel: z.string().default(""),
  ollamaCloudSubModelName: z.string().default(""),
  ollamaThinkingMode: z
    .enum(["auto", "off", "on", "low", "medium", "high"])
    .default("auto"),
  autoContinueChat: z.boolean().default(false),
  autoContinueMinTokens: z.number().default(0),
  removeIncompleteResponse: z.boolean().default(false),
  customTokenizer: z.string().default("tik"),
  hanuraiTokens: z.number().default(1000),
  hanuraiSplit: z.boolean().default(false),
  hanuraiEnable: z.boolean().default(false),
  textAreaSize: z.number().default(0),
  sideBarSize: z.number().default(0),
  textAreaTextSize: z.number().default(0),
  combineTranslation: z.boolean().default(false),
  dynamicAssets: z.boolean().default(false),
  dynamicAssetsEditDisplay: z.boolean().default(false),
  globalChatVariables: z.record(z.string(), z.string()).default(() => ({})),
  hypaAllocatedTokens: z.number().default(3000),
  hypaChunkSize: z.number().default(3000),
  cohereAPIKey: z.string().default(""),
  goCharacterOnImport: z.boolean().default(false),
  dallEQuality: z.string().default("standard"),
  font: z.string().default("default"),
  customFont: z.string().default(""),
  lineHeight: z.number().default(1.25),
  stabilityModel: z.string().default("sd3-large"),
  stabilityKey: z.string().default(""),
  stabllityStyle: z.string().default(""),
  legacyTranslation: z.boolean().default(false),
  comfyConfig: comfyConfigSchema.prefault({}),
  comfyUiUrl: z.string().default("http://localhost:8188"),
  useLegacyGUI: z.boolean().default(false),
  claudeCachingExperimental: z.boolean().default(false),
  hideApiKey: z.boolean().default(true),
  unformatQuotes: z.boolean().default(false),
  enableDevTools: z.boolean().default(false),
  falToken: z.string().default(""),
  falModel: z.string().default("fal-ai/flux/dev"),
  falLora: z.string().default(""),
  falLoraName: z.string().default(""),
  falLoraScale: z.number().default(1),
  customCSS: z.string().default(""),
  betaMobileGUI: z.boolean().default(false),
  statics: staticsSchema.prefault({}),
  customQuotes: z.boolean().default(false),
  customQuotesData: z
    .tuple([z.string(), z.string(), z.string(), z.string()])
    .default(() => [...defaultQuotesTuple]),
  customGUI: z.string().default(""),
  guiHTML: z.string().default(""),
  OAIPrediction: z.string().default(""),
  vertexPrivateKey: z.string().default(""),
  vertexClientEmail: z.string().default(""),
  vertexAccessToken: z.string().default(""),
  vertexAccessTokenExpires: z.number().default(0),
  vertexRegion: z.string().default("global"),
  translateBeforeHTMLFormatting: z.boolean().default(false),
  autoTranslateCachedOnly: z.boolean().default(false),
  lightningRealmImport: z.boolean().default(false),
  notification: z.boolean().default(false),
  googleClaudeTokenizing: z.boolean().default(false),
  presetChain: z.string().default(""),
  legacyMediaFindings: z.boolean().optional(),
  geminiStream: z.boolean().optional(),
  assetMaxDifference: z.number().default(4),
  auxModelUnderModelSettings: z.boolean().default(false),
  menuSideBar: z.boolean().default(false),
  pluginV2: z.array(pluginSchema).default(() => []),
  showSavingIcon: z.boolean().default(false),
  showChatTabs: z.boolean().default(true),
  chatEdgeFade: z.boolean().default(false),
  chatEdgeFadeSize: z.number().default(48),
  chatEdgeFadeCurve: z
    .enum(["cosine", "linear", "ease-out", "buffered"])
    .default("cosine"),
  chatEdgeFadeFromBottom: z.boolean().default(false),
  fixedChatTextareaBottomCover: z.boolean().default(false),
  banCharacterset: z.array(z.string()).default(() => []),
  showPromptComparison: z.boolean().default(false),
  hypaV3: z.boolean().default(false),
  hypaV3Settings: hypaV3RuntimeSettingsSchema.prefault({}),
  hypaV3Presets: z
    .array(hypaV3RuntimePresetSchema)
    .default(() => [createHypaV3Preset("Default")]),
  hypaV3PresetId: z.number().default(0),
  realmDirectOpen: z.boolean().default(false),
  blockedRealmCreators: z.array(blockedRealmCreatorSchema).default(() => []),
  OaiCompAPIKeys: z.record(z.string(), z.string()).default(() => ({})),
  inlayErrorResponse: z.boolean().default(false),
  bulkEnabling: z.boolean().default(false),
  showTranslationLoading: z.boolean().default(false),
  showDeprecatedTriggerV1: z.boolean().default(false),
  showDeprecatedTriggerV2: z.boolean().default(false),
  returnCSSError: z.boolean().default(true),
  checkCorruption: z.boolean().default(false),
  toggleConfirmRecommendedPreset: z.boolean().default(false),
  useExperimentalGoogleTranslator: z.boolean().default(false),
  antiServerOverloads: z.boolean().default(false),
  hypaCustomSettings: hypaCustomSettingsSchema.prefault({}),
  localActivationInGlobalLorebook: z.boolean().default(false),
  showFolderName: z.boolean().default(false),
  automaticCachePoint: z.boolean().default(false),
  coldstorage: z.boolean().default(true),
  claudeRetrivalCaching: z.boolean().default(false),
  playMessageOnTranslateEnd: z.boolean().default(false),
  doNotChangeSeperateModels: z.boolean().default(false),
  hotkeys: z
    .array(hotkeySchema)
    .default(() => safeStructuredClone(defaultHotkeys)),
  doNotChangeFallbackModels: z.boolean().default(false),
  customModels: z.array(customModelSchema).default(() => []),
  igpPrompt: z.string().default(""),
  useTokenizerCaching: z.boolean().default(false),
  showMenuHypaMemoryModal: z.boolean().default(false),
  authRefreshes: z.array(authRefreshSchema).default(() => []),
  promptInfoInsideChat: z.boolean().default(false),
  promptTextInfoInsideChat: z.boolean().default(false),
  openAIFlexProcessing: z.boolean().default(false),
  claudeBatching: z.boolean().default(false),
  claude1HourCaching: z.boolean().default(false),
  rememberToolUsage: z.boolean().default(true),
  simplifiedToolUse: z.boolean().default(false),
  requestLocation: z.string().default(""),
  newImageHandlingBeta: z.boolean().optional(),
  enableModuleSubModel: z.boolean().default(false),
  showFirstMessagePages: z.boolean().default(false),
  streamGeminiThoughts: z.boolean().default(false),
  hubServerType: z.string().optional(),
  pluginCustomStorage: z.strictObject({}).prefault({}),
  ImagenModel: z.string().default("imagen-4.0-generate-001"),
  ImagenImageSize: z.string().default("1K"),
  ImagenAspectRatio: z.string().default("1:1"),
  ImagenPersonGeneration: z.string().default("allow_all"),
  enableScrollToActiveChar: z.boolean().default(true),
  openaiCompatImage: openaiCompatImageSchema.prefault({}),
  wavespeedImage: wavespeedImageSchema.prefault({}),
  settingsCloseButtonSize: z.number().default(24),
  promptDiffPrefs: promptDiffPrefsSchema.prefault({}),
  enableBookmark: z.boolean().optional(),
  hideAllImages: z.boolean().default(false),
  lowSpecMode: z.boolean().default(false),
  waitingMinigame: z.boolean().default(true),
  useLiquidLoadingSpinner: z.boolean().default(false),
  preloadRecentSessionThumbnails: z.boolean().default(false),
  assetCacheEntries: z
    .number()
    .default(getImageCacheLimit({}, "assetCacheEntries", isCapacitor)),
  assetCacheSizeMB: z
    .number()
    .default(getImageCacheLimit({}, "assetCacheSizeMB", isCapacitor)),
  thumbnailCacheEntries: z
    .number()
    .default(getImageCacheLimit({}, "thumbnailCacheEntries", isCapacitor)),
  thumbnailCacheSizeMB: z
    .number()
    .default(getImageCacheLimit({}, "thumbnailCacheSizeMB", isCapacitor)),
  characterImageCacheEntries: z
    .number()
    .default(getImageCacheLimit({}, "characterImageCacheEntries", isCapacitor)),
  fullResolutionImageCacheEntries: z
    .number()
    .default(
      getImageCacheLimit({}, "fullResolutionImageCacheEntries", isCapacitor),
    ),
  chatParserCacheEntries: z
    .number()
    .default(getImageCacheLimit({}, "chatParserCacheEntries", isCapacitor)),
  blurHiddenCharacters: z.boolean().default(true),
  characterFavorites: z.array(z.string()).default(() => []),
  characterHidden: z.array(z.string()).default(() => []),
  autoScrollToNewMessage: z.boolean().default(true),
  alwaysScrollToNewMessage: z.boolean().default(false),
  newMessageButtonStyle: z.string().default("bottom-center"),
  generationStatsPosition: z
    .enum(["bottom-right", "bottom-left", "top-right", "top-left", "off"])
    .default("bottom-right"),
  chatLoadInitialPages: z.number().default(DEFAULT_CHAT_LOAD_INITIAL_PAGES),
  chatLoadAdditionalPages: z
    .number()
    .default(DEFAULT_CHAT_LOAD_ADDITIONAL_PAGES),
  streamingDisplayOptimizationMode: z
    .enum(["off", "balanced", "strong"])
    .default("off"),
  pluginDevelopMode: z.boolean().optional(),
  echoMessage: z.string().default("Echo Message"),
  echoDelay: z.number().default(0),
  createFolderOnBranch: z.boolean().default(true),
  hamburgerButtonBottom: z.boolean().default(false),
  enableRemoteSaving: z.boolean().optional(),
  blockquoteStyling: z.boolean().optional(),
  dynamicModelRegistry: z.boolean().default(true),
  enableRisuaiProTools: z.boolean().default(false),
  epEnabled: z.boolean().optional(),
  seperateParametersByModel: z.boolean().optional(),
  disableSeperateParameterChangeOnPresetChange: z.boolean().optional(),
  saveSignatures: z.boolean().default(false),
  keepSessionAlive: z.enum(["off", "pip", "sound"]).default("off"),
  longPressToPopupEditor: z.boolean().default(false),
  loadouts: z.array(loadoutSchema).default(() => []),
  loadoutApplyOptions: loadoutApplyOptionsSchema.prefault({}),
  disableAprilFools: z.boolean().optional(),
  customSidebarItems: z.array(customSidebarItemSchema).default(() => []),
  lastLoadedLoadoutName: z.string().default(""),
  moveInsteadOfCopyOnCMPConvert: z.boolean().default(false),
  skipSavingAssetsOnWebSync: z.boolean().default(true),
  localBackupDatabasePageRecords: z
    .number()
    .default(DEFAULT_LOCAL_BACKUP_PERFORMANCE.databasePageRecords),
  localBackupFragmentRecords: z
    .number()
    .default(DEFAULT_LOCAL_BACKUP_PERFORMANCE.fragmentRecords),
  localBackupWriterBufferKiB: z
    .number()
    .default(DEFAULT_LOCAL_BACKUP_PERFORMANCE.writerBufferKiB),
  localBackupProgressUpdateMs: z
    .number()
    .default(DEFAULT_LOCAL_BACKUP_PERFORMANCE.progressUpdateMs),
  resizeTextarea: z.boolean().default(false),
});

/**
 * Creates a fresh `DatabaseSettings` object populated from `databaseSettingsSchema` defaults.
 * `databaseSettingsSchema` 기본값으로 채워진 새 `DatabaseSettings` 객체를 생성함.
 *
 * @returns Default database settings. 기본 데이터베이스 설정.
 */
export function createDefaultDatabaseSettings(): DatabaseSettings {
  return databaseSettingsSchema.parse({});
}

export { hypaV3PresetSchema };
