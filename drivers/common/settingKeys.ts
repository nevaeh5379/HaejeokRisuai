import { z } from "zod";
import type { SettingFields } from "../../shared/storage/src/sqlStorageTypes.ts";

/** Every persisted root setting key known to the protocol. */
const SETTING_KEYS = [
  "ImagenAspectRatio", "ImagenImageSize", "ImagenModel", "ImagenPersonGeneration", "JinjaTemplate", "NAIApiKey",
  "NAII2I", "NAIImgConfig", "NAIImgModel", "NAIImgUrl", "NAIREF", "NAISettings",
  "NAIadventure", "NAIappendName", "OAIPrediction", "OaiCompAPIKeys", "PresensePenalty", "account",
  "activeBotPresetId", "activePersonaId", "adaptiveThinkingEffort", "additionalParams", "additionalPrompt", "aiModel",
  "ainconfig", "allowAllExtentionFiles", "alwaysScrollToNewMessage", "androidWidgetBotCount", "animationSpeed", "antiClaudeOverload",
  "antiServerOverloads", "apiType", "applyAdditionalParamsToAll", "askRemoval", "assetCacheEntries", "assetCacheSizeMB",
  "assetMaxDifference", "assetWidth", "authRefreshes", "autoColorAdapt", "autoContinueChat", "autoContinueMinTokens",
  "autoHideAndroidNavigationBar", "autoHideAndroidNavigationBarInSidebar", "autoScrollToNewMessage", "autoSuggestClean", "autoSuggestPrefix", "autoSuggestPrompt",
  "autoTranslate", "autoTranslateCachedOnly", "autofillRequestUrl", "automaticCachePoint", "auxModelUnderModelSettings", "banCharacterset",
  "betaMobileGUI", "bias", "blockedRealmCreators", "blockquoteStyling", "blurHiddenCharacters", "botSettingAtStart",
  "bulkEnabling", "chainOfThought", "characterFavorites", "characterHidden", "characterImageCacheEntries", "characterOrder",
  "chatEdgeFade", "chatEdgeFadeCurve", "chatEdgeFadeFromBottom", "chatEdgeFadeSize", "chatLimitSize", "chatLoadAdditionalPages",
  "chatLoadInitialPages", "chatParserCacheEntries", "checkCorruption", "cipherChat", "classicMaxWidth", "claude1HourCaching",
  "claudeAPIKey", "claudeAws", "claudeBatching", "claudeCachingExperimental", "claudeRetrivalCaching", "clickToEdit",
  "cohereAPIKey", "coldstorage", "colorAdaptEngine", "colorScheme", "colorSchemeName", "combineTranslation",
  "comfyConfig", "comfyUiUrl", "createFolderOnBranch", "currentPluginProvider", "customAPIFormat", "customBackground",
  "customCSS", "customColorScheme", "customFlags", "customFont", "customGUI", "customModels",
  "customPromptTemplateToggle", "customProxyRequestModel", "customProxySubRequestModel", "customQuotes", "customQuotesData", "customSidebarItems",
  "customTextTheme", "customTokenizer", "dallEQuality", "deeplOptions", "deeplXOptions", "deepseekReasoningEffort",
  "deepseekThinkingType", "descriptionPrefix", "didFirstSetup", "disableAprilFools", "disableSeperateParameterChangeOnPresetChange", "doNotChangeFallbackModels",
  "doNotChangeSeperateModels", "dynamicAssets", "dynamicAssetsEditDisplay", "dynamicModelRegistry", "dynamicOutput", "echoDelay",
  "echoMessage", "elevenLabKey", "emotionProcesser", "emotionPrompt", "emotionPrompt2", "enableBlockPartialEdit",
  "enableBookmark", "enableCustomFlags", "enableDevTools", "enableDragPartialEdit", "enableModuleSubModel", "enableRemoteSaving",
  "enableRisuaiProTools", "enableScrollToActiveChar", "enabledModules", "epEnabled", "extractJson", "falLora",
  "falLoraName", "falLoraScale", "falModel", "falToken", "fallbackModels", "fallbackWhenBlankResponse",
  "fishSpeechKey", "fixedChatTextarea", "fixedChatTextareaBottomCover", "font", "forceProxyAsOpenAI", "forceReplaceUrl",
  "formatingOrder", "formatversion", "frequencyPenalty", "fullResolutionImageCacheEntries", "fullScreen", "geminiStream",
  "genTime", "generationSeed", "generationStatsPosition", "globalChatVariables", "globalNote", "globalscript",
  "goCharacterOnImport", "google", "googleClaudeTokenizing", "googleSafetySettings", "gptVisionQuality", "groupOtherBotRole",
  "groupTemplate", "guiHTML", "hamburgerButtonBottom", "hanuraiEnable", "hanuraiSplit", "hanuraiTokens",
  "heightMode", "hideAllImages", "hideApiKey", "hideRealm", "hordeConfig", "hotkeys",
  "htmlTranslation", "hubServerType", "huggingfaceKey", "hypaAllocatedTokens", "hypaChunkSize", "hypaCustomSettings",
  "hypaMemory", "hypaMemoryKey", "hypaModel", "hypaV3", "hypaV3PresetId", "hypaV3Presets",
  "hypaV3Settings", "hypav2", "iconsize", "igpPrompt", "illustration", "imageCompression",
  "inlayErrorResponse", "instantRemove", "instructChatTemplate", "jailbreak", "jailbreakToggle", "jsonSchema",
  "jsonSchemaEnabled", "keepSessionAlive", "keiServerURL", "koboldURL", "language", "lastLoadedLoadoutName",
  "lastPatchNoteCheckVersion", "legacyMediaFindings", "legacyTranslation", "lightningRealmImport", "lineHeight", "linuxCsdSidebarOpacity",
  "linuxWindowDecoration", "loadoutApplyOptions", "loadouts", "localActivationInGlobalLorebook", "localBackupDatabasePageRecords", "localBackupFragmentRecords",
  "localBackupProgressUpdateMs", "localBackupWriterBufferKiB", "localNetworkMode", "localNetworkTimeoutSec", "localStopStrings", "longPressToPopupEditor",
  "loreBook", "loreBookDepth", "loreBookPage", "loreBookToken", "lowSpecMode", "macosNativeSidebarBlur",
  "macosSidebarOpacity", "macosSidebarTransparency", "mainPrompt", "mancerHeader", "maxContext", "maxResponse",
  "maxSupaChunkSize", "memoryAlgorithmType", "memoryLimitThickness", "menuSideBar", "min_p", "mistralKey",
  "modelTools", "moduleFolders", "moduleIntergration", "moduleOrder", "moduleSandboxGroups", "modules",
  "moveInsteadOfCopyOnCMPConvert", "nanogptKey", "nanogptProvider", "nanogptRequestModel", "nanogptRequestModelName", "nanogptSubProvider",
  "nanogptSubRequestModel", "nanogptSubRequestModelName", "nanogptSubUseSubscriptionEndpoint", "nanogptSubscriptionState", "nanogptUseSubscriptionEndpoint", "newImageHandlingBeta",
  "newMessageButtonStyle", "newOAIHandle", "noWaitForTranslate", "notification", "novelai", "novellistAPI",
  "ollamaApiKey", "ollamaCloudModel", "ollamaCloudModelName", "ollamaCloudSubModel", "ollamaCloudSubModelName", "ollamaInputMode",
  "ollamaModel", "ollamaModelName", "ollamaModelSource", "ollamaRequestFormat", "ollamaSubModel", "ollamaSubModelName",
  "ollamaThinkingMode", "ollamaURL", "ooba", "openAIFlexProcessing", "openAIKey", "openaiCompatImage",
  "openrouterFallback", "openrouterKey", "openrouterMiddleOut", "openrouterProvider", "openrouterRequestModel", "openrouterSubRequestModel",
  "outputImageModal", "personaNote", "personas", "playMessage", "playMessageOnTranslateEnd", "pluginCustomStorage",
  "pluginDevelopMode", "pluginV2", "preloadRecentSessionThumbnails", "presetChain", "promptDiffPrefs", "promptInfoInsideChat",
  "promptPreprocess", "promptSettings", "promptTemplate", "promptTextInfoInsideChat", "providerModelOverrides", "proxyKey",
  "proxyRequestModel", "realmDirectOpen", "reasonEffort", "regex", "rememberToolUsage", "removeIncompleteResponse",
  "removePunctuationHypa", "repetition_penalty", "requestInfoInsideChat", "requestLocation", "requestRetrys", "resizeTextarea",
  "returnCSSError", "reverseProxyOobaArgs", "reverseProxyOobaMode", "roundIcons", "saveSignatures", "saveTime",
  "sdCFG", "sdConfig", "sdProvider", "sdSteps", "selectedPersona", "sendWithEnter",
  "seperateModels", "seperateModelsForAxModels", "seperateParameters", "seperateParametersByModel", "seperateParametersEnabled", "settingsCloseButtonSize",
  "showChatTabs", "showDeprecatedTriggerV1", "showDeprecatedTriggerV2", "showFirstMessagePages", "showFolderName", "showMemoryLimit",
  "showMenuChatList", "showMenuHypaMemoryModal", "showPromptComparison", "showSavingIcon", "showTranslationLoading", "showUnrecommended",
  "sideBarSize", "sideMenuRerollButton", "simplifiedToolUse", "skipSavingAssetsOnWebSync", "stabilityKey", "stabilityModel",
  "stabllityStyle", "statics", "streamGeminiThoughts", "streamingDisplayOptimizationMode", "strictJsonSchema", "subModel",
  "supaMemoryKey", "supaMemoryPrompt", "supaModelType", "swipe", "systemContentReplacement", "systemRoleReplacement",
  "temperature", "templateDefaultVariables", "textAreaSize", "textAreaTextSize", "textBorder", "textScreenBorder",
  "textScreenColor", "textScreenRounded", "textTheme", "textgenWebUIBlockingURL", "textgenWebUIStreamURL", "theme",
  "thinkingTokens", "thinkingType", "thumbnailCacheEntries", "thumbnailCacheSizeMB", "toggleConfirmRecommendedPreset", "top_a",
  "top_k", "top_p", "translateBeforeHTMLFormatting", "translator", "translatorInputLanguage", "translatorMaxResponse",
  "translatorPresetId", "translatorPresets", "translatorPrompt", "translatorType", "ttsAutoSpeech", "uiTheme",
  "unformatQuotes", "upstreamSaveKV", "useAdditionalAssetsPreview", "useAutoSuggestions", "useAutoTranslateInput", "useChatCopy",
  "useChatIllustrations", "useChatSticker", "useExperimental", "useExperimentalGoogleTranslator", "useInstructPrompt", "useLegacyGUI",
  "useLiquidLoadingSpinner", "usePlainFetch", "useSayNothing", "useStreaming", "useTokenizerCaching", "verbosity",
  "vertexAccessToken", "vertexAccessTokenExpires", "vertexClientEmail", "vertexPrivateKey", "vertexRegion", "voicevoxUrl",
  "voyageApiKey", "waifuWidth", "waifuWidth2", "waitingMinigame", "wavespeedImage", "webUiUrl",
  "zoomsize",
] as const;

/** Concrete schema of a persisted root setting key. */
export const settingKeySchema = z.enum(SETTING_KEYS);

/** Typed root setting key inferred from the schema. */
export type SettingKey = z.infer<typeof settingKeySchema>;

type AssertNever<T extends never> = T;
export type SettingKeyExhaustivenessCheck = [
  AssertNever<Exclude<keyof SettingFields, SettingKey>>,
  AssertNever<Exclude<SettingKey, keyof SettingFields>>,
];

/**
 * Filters raw persisted setting keys down to keys recognized by the current
 * protocol, safely ignoring legacy or removed rows stored in existing databases.
 * 저장된 원시 설정 키 목록에서 현재 프로토콜이 인식하는 키만 추려내며, 기존
 * 데이터베이스에 남아 있는 레거시·제거된 키 행은 안전하게 무시합니다.
 *
 * @param keys - Raw key strings read from the settings table. 설정 테이블에서 읽은 원시 키 문자열 목록입니다.
 * @returns Validated protocol setting keys. 검증된 프로토콜 설정 키 목록입니다.
 */
export function parseKnownSettingKeys(keys: readonly string[]): SettingKey[] {
  const result: SettingKey[] = [];
  for (const key of keys) {
    const parsed = settingKeySchema.safeParse(key);
    if (parsed.success) result.push(parsed.data);
  }
  return result;
}
