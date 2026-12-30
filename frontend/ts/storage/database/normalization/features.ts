import { createHypaV3Preset } from "../../../process/memory/hypav3Preset";
import { normalizeTranslatorPresetState } from "../../../translator/presets";
import { safeStructuredClone } from "../../../util/polyfill";
import { defaultHotkeys } from "../../../gui/defaulthotkeys";
import { LLMFormat } from "../../../model/types";
import type { DatabaseSettings as Database } from "@risuai/protocol/domain/database.ts";
import { z } from "zod";
import type { TranslatorPreset } from "@risuai/protocol/domain/translatorPresets.ts";
import {
  defaultBoolean,
  defaultArray,
  defaultLooseObject,
  defaultNumber,
  defaultPicklist,
  defaultString,
  defaultStringArray,
  mergeDefaults,
  optionalBoolean,
  optionalString,
  parseDefaults,
} from "./zodDefaults";

const llmFormatOptions = [
  LLMFormat.OpenAICompatible,
  LLMFormat.OpenAILegacyInstruct,
  LLMFormat.Anthropic,
  LLMFormat.AnthropicLegacy,
  LLMFormat.Mistral,
  LLMFormat.GoogleCloud,
  LLMFormat.VertexAIGemini,
  LLMFormat.NovelList,
  LLMFormat.Cohere,
  LLMFormat.NovelAI,
  LLMFormat.WebLLM,
  LLMFormat.OobaLegacy,
  LLMFormat.Plugin,
  LLMFormat.Ooba,
  LLMFormat.Kobold,
  LLMFormat.Ollama,
  LLMFormat.Horde,
  LLMFormat.AWSBedrockClaude,
  LLMFormat.OpenAIResponseAPI,
  LLMFormat.Echo,
  LLMFormat.NanoGPT,
  LLMFormat.NanoGPTResponses,
  LLMFormat.NanoGPTMessages,
  LLMFormat.NanoGPTLegacy,
] as const;

const featureScalarDefaults = {
  useChatIllustrations: defaultBoolean(false),
  useInstructPrompt: defaultBoolean(false),
  hanuraiEnable: defaultBoolean(false),
  hanuraiSplit: defaultBoolean(false),
  hanuraiTokens: defaultNumber(1000),
  textAreaSize: defaultNumber(0),
  sideBarSize: defaultNumber(0),
  textAreaTextSize: defaultNumber(0),
  combineTranslation: defaultBoolean(false),
  customPromptTemplateToggle: defaultString(),
  templateDefaultVariables: defaultString(),
  hypaAllocatedTokens: defaultNumber(3000),
  hypaChunkSize: defaultNumber(3000),
  dallEQuality: defaultString("standard"),
  font: defaultString("default"),
  customFont: defaultString(),
  lineHeight: defaultNumber(1.25),
  stabilityModel: defaultString("sd3-large"),
  stabllityStyle: defaultString(),
  legacyTranslation: defaultBoolean(false),
  comfyUiUrl: defaultString("http://localhost:8188"),
  hideApiKey: defaultBoolean(true),
  unformatQuotes: defaultBoolean(false),
  ttsAutoSpeech: defaultBoolean(false),
  autoColorAdapt: defaultBoolean(false),
  colorAdaptEngine: defaultPicklist(
    ["oklch", "colord", "leonardo", "darkreader"],
    "oklch",
  ),
  translatorInputLanguage: defaultString("auto"),
  falModel: defaultString("fal-ai/flux/dev"),
  falLoraScale: defaultNumber(1),
  customCSS: defaultString(),
  strictJsonSchema: defaultBoolean(true),
  customQuotes: defaultBoolean(false),
  groupOtherBotRole: defaultString("user"),
  customGUI: defaultString(),
  systemContentReplacement: defaultString("system: {{slot}}"),
  systemRoleReplacement: defaultPicklist(["user", "assistant"], "user"),
  vertexAccessToken: defaultString(),
  vertexAccessTokenExpires: defaultNumber(0),
  vertexClientEmail: defaultString(),
  vertexPrivateKey: defaultString(),
  vertexRegion: defaultString("global"),
  seperateParametersEnabled: defaultBoolean(false),
  enableCustomFlags: defaultBoolean(false),
  assetMaxDifference: defaultNumber(4),
  showSavingIcon: defaultBoolean(false),
  showPromptComparison: defaultBoolean(false),
  showChatTabs: defaultBoolean(true),
  chatEdgeFade: defaultBoolean(false),
  chatEdgeFadeSize: defaultNumber(48),
  chatEdgeFadeCurve: defaultPicklist(
    ["cosine", "linear", "ease-out", "buffered"] as const,
    "cosine",
  ),
  chatEdgeFadeFromBottom: defaultBoolean(false),
  fixedChatTextareaBottomCover: defaultBoolean(false),
  reasonEffort: defaultNumber(0),
  verbosity: defaultNumber(1),
  hypaV3PresetId: defaultNumber(0),
  showDeprecatedTriggerV2: defaultBoolean(false),
  returnCSSError: defaultBoolean(true),
  realmDirectOpen: defaultBoolean(false),
  blockedRealmCreators: defaultArray(
    z.strictObject({ id: z.string(), name: z.string() }),
  ),
  checkCorruption: defaultBoolean(false),
  toggleConfirmRecommendedPreset: defaultBoolean(false),
  useExperimentalGoogleTranslator: defaultBoolean(false),
  thinkingType: defaultPicklist(["off", "budget", "adaptive"], "budget"),
  deepseekThinkingType: defaultPicklist(["off", "enabled"], "off"),
  adaptiveThinkingEffort: defaultPicklist(
    ["low", "medium", "high", "xhigh", "max"],
    "high",
  ),
  deepseekReasoningEffort: defaultPicklist(["high", "max"], "high"),
  customAPIFormat: defaultPicklist(
    llmFormatOptions,
    LLMFormat.OpenAICompatible,
  ),
  doNotChangeSeperateModels: defaultBoolean(false),
  seperateModelsForAxModels: defaultBoolean(false),
  enableScrollToActiveChar: defaultBoolean(true),
};
const featureScalarKeys = [
  "useChatIllustrations",
  "useInstructPrompt",
  "hanuraiEnable",
  "hanuraiSplit",
  "hanuraiTokens",
  "textAreaSize",
  "sideBarSize",
  "textAreaTextSize",
  "combineTranslation",
  "customPromptTemplateToggle",
  "templateDefaultVariables",
  "hypaAllocatedTokens",
  "hypaChunkSize",
  "dallEQuality",
  "font",
  "customFont",
  "lineHeight",
  "stabilityModel",
  "stabllityStyle",
  "legacyTranslation",
  "comfyUiUrl",
  "hideApiKey",
  "unformatQuotes",
  "ttsAutoSpeech",
  "autoColorAdapt",
  "colorAdaptEngine",
  "translatorInputLanguage",
  "falModel",
  "falLoraScale",
  "customCSS",
  "strictJsonSchema",
  "customQuotes",
  "groupOtherBotRole",
  "customGUI",
  "systemContentReplacement",
  "systemRoleReplacement",
  "vertexAccessToken",
  "vertexAccessTokenExpires",
  "vertexClientEmail",
  "vertexPrivateKey",
  "vertexRegion",
  "seperateParametersEnabled",
  "enableCustomFlags",
  "assetMaxDifference",
  "showSavingIcon",
  "showPromptComparison",
  "showChatTabs",
  "chatEdgeFade",
  "chatEdgeFadeSize",
  "chatEdgeFadeCurve",
  "chatEdgeFadeFromBottom",
  "fixedChatTextareaBottomCover",
  "reasonEffort",
  "verbosity",
  "hypaV3PresetId",
  "showDeprecatedTriggerV2",
  "returnCSSError",
  "realmDirectOpen",
  "blockedRealmCreators",
  "checkCorruption",
  "toggleConfirmRecommendedPreset",
  "useExperimentalGoogleTranslator",
  "thinkingType",
  "deepseekThinkingType",
  "adaptiveThinkingEffort",
  "deepseekReasoningEffort",
  "customAPIFormat",
  "doNotChangeSeperateModels",
  "seperateModelsForAxModels",
  "enableScrollToActiveChar",
] as const;

type FeatureScalarDefaults = ReturnType<
  typeof parseDefaults<typeof featureScalarDefaults>
>;

function applyFeatureScalarDefaults(
  data: FeatureDatabaseTarget,
  parsed: FeatureScalarDefaults,
): void {
  for (const key of featureScalarKeys) {
    data[key] = parsed[key];
  }
}


const hypaCustomSettingsDefaults = {
  url: defaultString(),
  key: defaultString(),
  model: defaultString(),
};

const separateModelDefaults = {
  memory: defaultString(),
  emotion: defaultString(),
  translate: defaultString(),
  otherAx: defaultString(),
};

const providerModelOverrideDefaults = {
  ollamaModel: optionalString(),
  ollamaModelName: optionalString(),
  ollamaCloudModel: optionalString(),
  ollamaCloudModelName: optionalString(),
  openrouterRequestModel: optionalString(),
  customProxyRequestModel: optionalString(),
  nanogptRequestModel: optionalString(),
  nanogptRequestModelName: optionalString(),
  nanogptProvider: optionalString(),
  nanogptUseSubscriptionEndpoint: optionalBoolean(),
};

const providerModelOverridesDefaults = {
  memory: defaultLooseObject(providerModelOverrideDefaults),
  emotion: defaultLooseObject(providerModelOverrideDefaults),
  translate: defaultLooseObject(providerModelOverrideDefaults),
  otherAx: defaultLooseObject(providerModelOverrideDefaults),
};

const fallbackModelDefaults = {
  model: defaultStringArray(),
  memory: defaultStringArray(),
  emotion: defaultStringArray(),
  translate: defaultStringArray(),
  otherAx: defaultStringArray(),
};

const comfyConfigDefaults = {
  workflow: defaultString(),
  workflows: defaultArray(
    z.strictObject({
      id: defaultString(),
      name: defaultString("Workflow"),
      workflow: defaultString(),
    }),
  ),
  selectedWorkflowId: defaultString(),
  posNodeID: defaultString(),
  posInputName: defaultString("text"),
  negNodeID: defaultString(),
  negInputName: defaultString("text"),
  timeout: defaultNumber(30),
};

const staticsDefaults = {
  messages: defaultNumber(0),
  imports: defaultNumber(0),
};

export type FeatureValidatedDefaults = Required<
  Pick<
    Database,
    | keyof typeof featureScalarDefaults
    | "hypaCustomSettings"
    | "seperateModels"
    | "fallbackModels"
    | "comfyConfig"
    | "statics"
    | "providerModelOverrides"
  >
>;

type FeatureDatabaseTarget = Partial<typeof featureScalarDefaults> & {
  hypaV3Presets?: unknown;
  hypaV3Settings?: unknown;
  supaMemoryPrompt?: unknown;
  antiClaudeOverload?: unknown;
  antiServerOverloads?: unknown;
  hypaCustomSettings?: unknown;
  seperateModels?: unknown;
  providerModelOverrides?: unknown;
  fallbackModels?: unknown;
  comfyConfig?: unknown;
  statics?: unknown;
  globalChatVariables?: unknown;
  customQuotesData?: unknown;
  seperateParameters?: unknown;
  customFlags?: unknown;
  banCharacterset?: unknown;
  OaiCompAPIKeys?: unknown;
  modelTools?: unknown;
  hotkeys?: unknown;
  translatorPrompt?: unknown;
  translatorMaxResponse?: unknown;
  translatorPresets?: unknown;
  translatorPresetId?: unknown;
};

const hypaV3SettingsSchema = z.strictObject({
  summarizationPrompt: z.unknown().optional(),
});

const hypaV3PresetEntrySchema = z.strictObject({
  name: z.unknown().optional(),
  settings: z.unknown().optional(),
});

const hypaV3PresetSettingsSchema = z.strictObject({
  summarizationPrompt: z.string().optional(),
  reSummarizationPrompt: z.string().optional(),
  memoryTokensRatio: z.number().optional(),
  extraSummarizationRatio: z.number().optional(),
  maxChatsPerSummary: z.number().optional(),
  recentMemoryRatio: z.number().optional(),
  similarMemoryRatio: z.number().optional(),
  enableSimilarityCorrection: z.boolean().optional(),
  preserveOrphanedMemory: z.boolean().optional(),
  processRegexScript: z.boolean().optional(),
  doNotSummarizeUserMessage: z.boolean().optional(),
  summaryChunkSeparator: z.string().optional(),
  useExperimentalImpl: z.boolean().optional(),
  summarizationRequestsPerMinute: z.number().optional(),
  summarizationMaxConcurrent: z.number().optional(),
  embeddingRequestsPerMinute: z.number().optional(),
  embeddingMaxConcurrent: z.number().optional(),
  alwaysToggleOn: z.boolean().optional(),
  queryChatCount: z.number().optional(),
});

const translatorPresetEntrySchema = z.strictObject({
  name: z.unknown().optional(),
  prompt: z.unknown().optional(),
  maxResponse: z.unknown().optional(),
});

const translatorPresetsSchema = z.array(translatorPresetEntrySchema);

function toTranslatorPresetPartial(
  entry: z.infer<typeof translatorPresetEntrySchema>,
): Partial<TranslatorPreset> {
  const preset: Partial<TranslatorPreset> = {};
  if (typeof entry.name === "string") preset.name = entry.name;
  if (typeof entry.prompt === "string") preset.prompt = entry.prompt;
  if (
    typeof entry.maxResponse === "number" &&
    Number.isFinite(entry.maxResponse)
  ) {
    preset.maxResponse = entry.maxResponse;
  }
  return preset;
}

const hotkeyActionSchema = z.strictObject({
  action: z.unknown().optional(),
});

const separateParametersSchema = z.strictObject({
  memory: z.unknown().optional(),
  emotion: z.unknown().optional(),
  translate: z.unknown().optional(),
  otherAx: z.unknown().optional(),
  overrides: z.unknown().optional(),
});

function createDefaultHypaV3Preset(data: FeatureDatabaseTarget) {
  const parsedSettings = hypaV3SettingsSchema.safeParse(data.hypaV3Settings);
  const settings = parsedSettings.success ? { ...parsedSettings.data } : {};
  const prompt = parsedSettings.success
    ? parsedSettings.data.summarizationPrompt
    : undefined;
  const supaPrompt = data.supaMemoryPrompt;
  let summarizationPrompt = "";
  if (typeof prompt === "string") {
    summarizationPrompt = prompt;
  } else if (typeof supaPrompt === "string") {
    summarizationPrompt = supaPrompt;
  }
  return createHypaV3Preset("Default", {
    ...settings,
    summarizationPrompt,
  });
}

function normalizeHypaV3PresetEntry(preset: unknown, index: number) {
  const parsedPreset = hypaV3PresetEntrySchema.safeParse(preset);
  const nameValue = parsedPreset.success ? parsedPreset.data.name : undefined;
  const settingsValue = parsedPreset.success
    ? parsedPreset.data.settings
    : undefined;
  const name =
    typeof nameValue === "string" && nameValue
      ? nameValue
      : `Preset ${index + 1}`;
  const parsedSettings = hypaV3PresetSettingsSchema.safeParse(settingsValue);
  const settings = parsedSettings.success ? { ...parsedSettings.data } : {};
  return createHypaV3Preset(name, settings);
}

function normalizeHypaV3Presets(data: FeatureDatabaseTarget): void {
  if (data.hypaV3Presets == null) {
    data.hypaV3Presets = [createDefaultHypaV3Preset(data)];
  }
  const presets = data.hypaV3Presets;
  if (Array.isArray(presets)) {
    data.hypaV3Presets = presets.map((entry, index) =>
      normalizeHypaV3PresetEntry(entry, index),
    );
  }
}

function migrateAntiClaudeOverload(data: FeatureDatabaseTarget): void {
  if (!data.antiClaudeOverload) return;
  data.antiClaudeOverload = false;
  data.antiServerOverloads = true;
}

function normalizeHypaCustomSettings(data: FeatureDatabaseTarget) {
  const parsed = mergeDefaults(
    hypaCustomSettingsDefaults,
    data.hypaCustomSettings,
  );
  data.hypaCustomSettings = parsed;
  return parsed;
}

function normalizeSeparateModels(data: FeatureDatabaseTarget) {
  const parsed = mergeDefaults(separateModelDefaults, data.seperateModels);
  data.seperateModels = parsed;
  return parsed;
}

function normalizeProviderModelOverrides(data: FeatureDatabaseTarget) {
  const parsed = mergeDefaults(
    providerModelOverridesDefaults,
    data.providerModelOverrides,
  );
  data.providerModelOverrides = parsed;
  return parsed;
}

function readHotkeyAction(hotkey: unknown): unknown {
  const parsed = hotkeyActionSchema.safeParse(hotkey);
  return parsed.success ? parsed.data.action : undefined;
}

function normalizeHotkeys(data: FeatureDatabaseTarget): void {
  const existing = data.hotkeys;
  if (!existing) {
    data.hotkeys = safeStructuredClone(defaultHotkeys);
  } else if (Array.isArray(existing)) {
    const existingActions = new Set<string>();
    for (const hotkey of existing) {
      const action = readHotkeyAction(hotkey);
      if (typeof action === "string") existingActions.add(action);
    }
    const newHotkeys = defaultHotkeys.filter(
      (hotkey) => !existingActions.has(hotkey.action),
    );
    if (newHotkeys.length > 0) {
      data.hotkeys = [
        ...Array.from(existing, (item: unknown): unknown => item),
        ...safeStructuredClone(newHotkeys),
      ];
    }
  }

  if (data.enableScrollToActiveChar === false && Array.isArray(data.hotkeys)) {
    data.hotkeys = Array.from(data.hotkeys, (item: unknown): unknown => item).filter(
      (hotkey) => readHotkeyAction(hotkey) !== "scrollToActiveChar",
    );
  }
}

const fallbackModelKeys = [
  "model",
  "memory",
  "emotion",
  "translate",
  "otherAx",
] as const;

function normalizeFallbackModels(data: FeatureDatabaseTarget) {
  const parsed = mergeDefaults(fallbackModelDefaults, data.fallbackModels);
  for (const key of fallbackModelKeys) {
    parsed[key] = parsed[key].filter(Boolean);
  }
  data.fallbackModels = parsed;
  return parsed;
}

function normalizeComfyConfig(data: FeatureDatabaseTarget) {
  const parsedComfy = mergeDefaults(comfyConfigDefaults, data.comfyConfig);
  const comfy = {
    ...parsedComfy,
    workflows: parsedComfy.workflows.map((item, index) => ({
      id: item.id || `workflow-${index}`,
      name: item.name,
      workflow: item.workflow,
    })),
  };
  if (!comfy.workflows.length && comfy.workflow) {
    comfy.workflows.push({
      id: "legacy",
      name: "Workflow",
      workflow: comfy.workflow,
    });
    comfy.workflow = "";
  }
  if (!comfy.workflows.some((item) => item.id === comfy.selectedWorkflowId)) {
    comfy.selectedWorkflowId = comfy.workflows[0]?.id ?? "";
  }
  data.comfyConfig = comfy;
  return comfy;
}

function ensureFeatureCollections(data: FeatureDatabaseTarget): void {
  if (data.globalChatVariables == null) {
    data.globalChatVariables = {};
  }
  if (data.customQuotesData == null) {
    data.customQuotesData = ["“", "”", "‘", "’"];
  }
  if (data.customFlags == null) data.customFlags = [];
  if (data.banCharacterset == null) {
    data.banCharacterset = [];
  }
  if (data.OaiCompAPIKeys == null) {
    data.OaiCompAPIKeys = {};
  }
  if (data.modelTools == null) data.modelTools = [];
}

function hasAllSeparateValues(values: {
  memory: unknown;
  emotion: unknown;
  translate: unknown;
  otherAx: unknown;
  overrides: unknown;
}): boolean {
  return (
    values.memory != null &&
    values.emotion != null &&
    values.translate != null &&
    values.otherAx != null &&
    values.overrides != null
  );
}

function valueOrEmptyObject(value: unknown): unknown {
  return value == null ? {} : value;
}

function ensureSeparateParameters(data: FeatureDatabaseTarget): void {
  const raw = data.seperateParameters;
  if (raw == null) {
    data.seperateParameters = {
      memory: {},
      emotion: {},
      translate: {},
      otherAx: {},
      overrides: {},
    };
    return;
  }
  const parsed = separateParametersSchema.safeParse(raw);
  const base = parsed.success ? parsed.data : {};
  const { memory, emotion, translate, otherAx, overrides } = base;
  if (
    hasAllSeparateValues({ memory, emotion, translate, otherAx, overrides })
  ) {
    return;
  }
  data.seperateParameters = {
    ...base,
    memory: valueOrEmptyObject(memory),
    emotion: valueOrEmptyObject(emotion),
    translate: valueOrEmptyObject(translate),
    otherAx: valueOrEmptyObject(otherAx),
    overrides: valueOrEmptyObject(overrides),
  };
}

function normalizeTranslatorState(data: FeatureDatabaseTarget): void {
  const prompt = data.translatorPrompt;
  const maxResponse = data.translatorMaxResponse;
  const parsedPresets = translatorPresetsSchema.safeParse(data.translatorPresets);
  const presets = parsedPresets.success
    ? parsedPresets.data.map(toTranslatorPresetPartial)
    : null;
  const presetId = data.translatorPresetId;
  const state = {
    ...(typeof prompt === "string" ? { translatorPrompt: prompt } : {}),
    ...(typeof maxResponse === "number"
      ? { translatorMaxResponse: maxResponse }
      : {}),
    ...(presets !== null ? { translatorPresets: presets } : {}),
    ...(typeof presetId === "number" ? { translatorPresetId: presetId } : {}),
  };
  const normalized = normalizeTranslatorPresetState(state);
  data.translatorPrompt = normalized.translatorPrompt;
  data.translatorMaxResponse = normalized.translatorMaxResponse;
  data.translatorPresets = normalized.translatorPresets;
  data.translatorPresetId = normalized.translatorPresetId;
}

export function normalizeFeatureDatabaseSettings(
  data: FeatureDatabaseTarget,
): void {
  const scalarDefaults = parseDefaults(featureScalarDefaults, data);
  applyFeatureScalarDefaults(data, scalarDefaults);
  normalizeComfyConfig(data);
  const statics = mergeDefaults(staticsDefaults, data.statics);
  data.statics = statics;
  ensureSeparateParameters(data);
  ensureFeatureCollections(data);
  normalizeHypaV3Presets(data);
  normalizeTranslatorState(data);
  migrateAntiClaudeOverload(data);
  normalizeHypaCustomSettings(data);
  normalizeSeparateModels(data);
  normalizeProviderModelOverrides(data);
  normalizeHotkeys(data);
  normalizeFallbackModels(data);
}
