import { createHypaV3Preset } from "../../../process/memory/hypav3Preset";
import { normalizeTranslatorPresetState } from "../../../translator/presets";
import { safeStructuredClone } from "../../../util/polyfill";
import { defaultHotkeys } from "../../../gui/defaulthotkeys";
import { LLMFormat } from "../../../model/types";
import type { DatabaseSettings as Database } from "@risuai/protocol/domain/database.ts";
import type { JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { object, string } from "valibot";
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
} from "@risuai/protocol/domain/valibotDefaults.ts";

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
  blockedRealmCreators: defaultArray(object({ id: string(), name: string() })),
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
    object({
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

type FeatureDatabaseTarget = {
  [K in keyof typeof featureScalarDefaults]?: unknown;
} & {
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

function createDefaultHypaV3Preset(data: FeatureDatabaseTarget) {
  const rawSettings = objectProperty(data, "hypaV3Settings");
  const settings =
    rawSettings !== null &&
    typeof rawSettings === "object" &&
    !Array.isArray(rawSettings)
      ? { ...rawSettings }
      : {};
  const prompt =
    rawSettings !== null && typeof rawSettings === "object"
      ? objectProperty(rawSettings, "summarizationPrompt")
      : undefined;
  const supaPrompt = objectProperty(data, "supaMemoryPrompt");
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
  const nameValue =
    preset !== null && typeof preset === "object"
      ? objectProperty(preset, "name")
      : undefined;
  const settingsValue =
    preset !== null && typeof preset === "object"
      ? objectProperty(preset, "settings")
      : undefined;
  const name =
    typeof nameValue === "string" && nameValue
      ? nameValue
      : `Preset ${index + 1}`;
  const settings =
    settingsValue !== null &&
    typeof settingsValue === "object" &&
    !Array.isArray(settingsValue)
      ? { ...settingsValue }
      : {};
  return createHypaV3Preset(name, settings);
}

function normalizeHypaV3Presets(data: FeatureDatabaseTarget): void {
  if (objectProperty(data, "hypaV3Presets") == null) {
    data.hypaV3Presets = [createDefaultHypaV3Preset(data)];
  }
  const presets = objectProperty(data, "hypaV3Presets");
  if (Array.isArray(presets)) {
    data.hypaV3Presets = presets.map(normalizeHypaV3PresetEntry);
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

function readJsonArray(value: unknown): JsonValue[] | null {
  const parsed = parseJsonValue(value);
  return Array.isArray(parsed) ? parsed : null;
}

function readHotkeyAction(hotkey: unknown): unknown {
  if (hotkey === null || typeof hotkey !== "object") return undefined;
  return objectProperty(hotkey, "action");
}

function normalizeHotkeys(data: FeatureDatabaseTarget): void {
  const existing = objectProperty(data, "hotkeys");
  const existingItems = readJsonArray(existing);
  if (!existing) {
    data.hotkeys = safeStructuredClone(defaultHotkeys);
  } else if (existingItems !== null) {
    const existingActions = new Set<string>();
    for (const hotkey of existingItems) {
      const action = readHotkeyAction(hotkey);
      if (typeof action === "string") existingActions.add(action);
    }
    const newHotkeys = defaultHotkeys.filter(
      (hotkey) => !existingActions.has(hotkey.action),
    );
    if (newHotkeys.length > 0) {
      data.hotkeys = [...existingItems, ...safeStructuredClone(newHotkeys)];
    }
  }

  if (data.enableScrollToActiveChar === false) {
    const hotkeys = readJsonArray(objectProperty(data, "hotkeys"));
    if (hotkeys !== null) {
      data.hotkeys = hotkeys.filter(
        (hotkey) => readHotkeyAction(hotkey) !== "scrollToActiveChar",
      );
    }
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
  if (objectProperty(data, "globalChatVariables") == null) {
    data.globalChatVariables = {};
  }
  if (objectProperty(data, "customQuotesData") == null) {
    data.customQuotesData = ["“", "”", "‘", "’"];
  }
  if (objectProperty(data, "customFlags") == null) data.customFlags = [];
  if (objectProperty(data, "banCharacterset") == null) {
    data.banCharacterset = [];
  }
  if (objectProperty(data, "OaiCompAPIKeys") == null) {
    data.OaiCompAPIKeys = {};
  }
  if (objectProperty(data, "modelTools") == null) data.modelTools = [];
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
  const raw = objectProperty(data, "seperateParameters");
  const base =
    raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const memory = objectProperty(base, "memory");
  const emotion = objectProperty(base, "emotion");
  const translate = objectProperty(base, "translate");
  const otherAx = objectProperty(base, "otherAx");
  const overrides = objectProperty(base, "overrides");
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
  const prompt = objectProperty(data, "translatorPrompt");
  const maxResponse = objectProperty(data, "translatorMaxResponse");
  const presets = readJsonArray(objectProperty(data, "translatorPresets"));
  const presetId = objectProperty(data, "translatorPresetId");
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
