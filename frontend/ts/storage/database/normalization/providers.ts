import { defaultColorScheme } from "@risuai/protocol/domain/colorScheme.ts";
import { fallback, object, picklist, type InferOutput } from "valibot";
import { LLMFormat } from "../../../model/types";
import type { DatabaseSettings as Database } from "@risuai/protocol/domain/database.ts";
import {
  oobaDefaults,
  ainDefaults,
  naiDefaults,
  promptSettingsDefaults,
} from "@risuai/protocol/domain/presetSchema.ts";
import { normalizePromptTemplate } from "../../presets/promptTemplateNormalization";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { assignDefaultIfMissing } from "./normalizeUtils";
import {
  defaultBoolean,
  defaultLooseObject,
  defaultNumber,
  defaultPicklist,
  defaultString,
  defaultStringArray,
  mergeDefaults,
  parseDefaults,
} from "@risuai/protocol/domain/valibotDefaults.ts";

const providerScalarDefaults = {
  classicMaxWidth: defaultBoolean(false),
  openrouterKey: defaultString(),
  openrouterRequestModel: defaultString("openai/gpt-3.5-turbo"),
  nanogptKey: defaultString(),
  nanogptRequestModel: defaultString(),
  nanogptRequestModelName: defaultString(),
  nanogptProvider: defaultString(),
  nanogptSubscriptionState: defaultString(),
  nanogptUseSubscriptionEndpoint: defaultBoolean(false),
  assetWidth: defaultNumber(-1),
  chatLimitSize: defaultNumber(-1),
  animationSpeed: defaultNumber(0.4),
  colorSchemeName: defaultString("default"),
  hypaModel: fallback(
    picklist([
      "custom",
      "ada",
      "openai3small",
      "openai3large",
      "voyageContext3",
    ]),
    "openai3small",
  ),
  mancerHeader: defaultString(),
  emotionProcesser: defaultPicklist(["submodel", "embedding"], "submodel"),
  translatorType: defaultPicklist(
    ["google", "deepl", "none", "llm", "deeplX", "bergamot"],
    "google",
  ),
  htmlTranslation: defaultBoolean(false),
  NAIadventure: defaultBoolean(false),
  NAIappendName: defaultBoolean(true),
  autofillRequestUrl: defaultBoolean(true),
  customProxyRequestModel: defaultString(),
  generationSeed: defaultNumber(-1),
  newOAIHandle: defaultBoolean(true),
  gptVisionQuality: defaultString("low"),
  huggingfaceKey: defaultString(),
  fishSpeechKey: defaultString(),
  top_p: defaultNumber(1),
  genTime: defaultNumber(1),
  keiServerURL: defaultString(),
  top_k: defaultNumber(0),
  openrouterFallback: defaultBoolean(true),
  openrouterMiddleOut: defaultBoolean(false),
  removePunctuationHypa: defaultBoolean(true),
  memoryLimitThickness: defaultNumber(1),
  heightMode: defaultString("normal"),
  antiClaudeOverload: defaultBoolean(false),
  maxSupaChunkSize: defaultNumber(1200),
  ollamaURL: defaultString(),
  ollamaModel: defaultString(),
  ollamaInputMode: defaultPicklist(["list", "manual"], "manual"),
  ollamaApiKey: defaultString(),
  ollamaModelName: defaultString(),
  ollamaCloudModel: defaultString(),
  ollamaCloudModelName: defaultString(),
  ollamaThinkingMode: defaultPicklist(
    ["auto", "off", "on", "low", "medium", "high"],
    "auto",
  ),
  autoContinueChat: defaultBoolean(false),
  autoContinueMinTokens: defaultNumber(0),
  repetition_penalty: defaultNumber(1),
  min_p: defaultNumber(0),
  top_a: defaultNumber(0),
  customTokenizer: defaultString("tik"),
  instructChatTemplate: defaultString("chatml"),
};

const localNetworkDefaults = {
  localNetworkMode: defaultBoolean(false),
  localNetworkTimeoutSec: defaultNumber(600),
};

const openRouterProviderDefaults = {
  order: defaultStringArray(),
  only: defaultStringArray(),
  ignore: defaultStringArray(),
};

const deeplOptionsDefaults = {
  key: defaultString(),
  freeApi: defaultBoolean(false),
};

const deeplXOptionsDefaults = {
  url: defaultString(),
  token: defaultString(),
};

const googleDefaults = {
  accessToken: defaultString(),
  projectId: defaultString(),
};

const colorSchemeDefaults = {
  bgcolor: defaultString(defaultColorScheme.bgcolor),
  darkbg: defaultString(defaultColorScheme.darkbg),
  borderc: defaultString(defaultColorScheme.borderc),
  selected: defaultString(defaultColorScheme.selected),
  draculared: defaultString(defaultColorScheme.draculared),
  textcolor: defaultString(defaultColorScheme.textcolor),
  textcolor2: defaultString(defaultColorScheme.textcolor2),
  darkBorderc: defaultString(defaultColorScheme.darkBorderc),
  darkbutton: defaultString(defaultColorScheme.darkbutton),
  type: fallback(picklist(["light", "dark"]), defaultColorScheme.type),
};

const providerNestedDefaults = {
  ooba: defaultLooseObject(oobaDefaults),
  ainconfig: defaultLooseObject(ainDefaults),
  NAISettings: defaultLooseObject(naiDefaults),
  colorScheme: defaultLooseObject(colorSchemeDefaults),
  deeplOptions: defaultLooseObject(deeplOptionsDefaults),
  deeplXOptions: defaultLooseObject(deeplXOptionsDefaults),
  google: defaultLooseObject(googleDefaults),
  promptSettings: defaultLooseObject(promptSettingsDefaults),
  openrouterProvider: defaultLooseObject(openRouterProviderDefaults),
};

export const providerDefaultsSchema = object({
  ...providerScalarDefaults,
  ...localNetworkDefaults,
  ...providerNestedDefaults,
  customColorScheme: defaultLooseObject(colorSchemeDefaults),
});

export type ProviderValidatedDefaults = InferOutput<
  typeof providerDefaultsSchema
>;

const providerScalarKeys = [
  "classicMaxWidth",
  "openrouterKey",
  "openrouterRequestModel",
  "nanogptKey",
  "nanogptRequestModel",
  "nanogptRequestModelName",
  "nanogptProvider",
  "nanogptSubscriptionState",
  "nanogptUseSubscriptionEndpoint",
  "assetWidth",
  "chatLimitSize",
  "animationSpeed",
  "colorSchemeName",
  "hypaModel",
  "mancerHeader",
  "emotionProcesser",
  "translatorType",
  "htmlTranslation",
  "NAIadventure",
  "NAIappendName",
  "autofillRequestUrl",
  "customProxyRequestModel",
  "generationSeed",
  "newOAIHandle",
  "gptVisionQuality",
  "huggingfaceKey",
  "fishSpeechKey",
  "top_p",
  "genTime",
  "keiServerURL",
  "top_k",
  "openrouterFallback",
  "openrouterMiddleOut",
  "removePunctuationHypa",
  "memoryLimitThickness",
  "heightMode",
  "antiClaudeOverload",
  "maxSupaChunkSize",
  "ollamaURL",
  "ollamaModel",
  "ollamaInputMode",
  "ollamaApiKey",
  "ollamaModelName",
  "ollamaCloudModel",
  "ollamaCloudModelName",
  "ollamaThinkingMode",
  "autoContinueChat",
  "autoContinueMinTokens",
  "repetition_penalty",
  "min_p",
  "top_a",
  "customTokenizer",
  "instructChatTemplate",
] as const;

const providerNestedKeys = [
  "ooba",
  "ainconfig",
  "NAISettings",
  "colorScheme",
  "deeplOptions",
  "deeplXOptions",
  "google",
  "promptSettings",
  "openrouterProvider",
] as const;

type ProviderScalarDefaults = ReturnType<
  typeof parseDefaults<typeof providerScalarDefaults>
>;

type ProviderNestedDefaults = ReturnType<
  typeof parseDefaults<typeof providerNestedDefaults>
>;

type ProviderDatabaseTarget = {
  [K in keyof typeof providerScalarDefaults]?: unknown;
} & {
  [K in keyof typeof providerNestedDefaults]?: unknown;
} & {
  localNetworkMode?: unknown;
  localNetworkTimeoutSec?: unknown;
  customColorScheme?: unknown;
  colorSchemeName?: unknown;
  colorScheme?: unknown;
  openrouterProvider?: unknown;
  openrouterSubRequestModel?: unknown;
  nanogptSubRequestModel?: unknown;
  nanogptSubRequestModelName?: unknown;
  nanogptSubProvider?: unknown;
  nanogptSubUseSubscriptionEndpoint?: unknown;
  customProxySubRequestModel?: unknown;
  regex?: unknown;
  reverseProxyOobaArgs?: unknown;
  additionalParams?: unknown;
  aiModel?: unknown;
  subModel?: unknown;
  ollamaModelSource?: unknown;
  ollamaRequestFormat?: unknown;
  ollamaSubModel?: unknown;
  ollamaSubModelName?: unknown;
  ollamaCloudSubModel?: unknown;
  ollamaCloudSubModelName?: unknown;
};

type LocalNetworkTarget = {
  localNetworkMode?: unknown;
  localNetworkTimeoutSec?: unknown;
};

function applyProviderScalarDefaults(
  data: ProviderDatabaseTarget,
  parsed: ProviderScalarDefaults,
): void {
  for (const key of providerScalarKeys) {
    data[key] = parsed[key];
  }
}

function applyProviderNestedDefaults(
  data: ProviderDatabaseTarget,
  parsed: ProviderNestedDefaults,
): void {
  for (const key of providerNestedKeys) {
    data[key] = parsed[key];
  }
}

function normalizeLocalNetworkSettings(settings: LocalNetworkTarget): void {
  const parsed = parseDefaults(localNetworkDefaults, settings);
  settings.localNetworkMode = parsed.localNetworkMode;
  settings.localNetworkTimeoutSec = parsed.localNetworkTimeoutSec;
}

function migrateOpenRouterProvider(
  value: unknown,
): Database["openrouterProvider"] | undefined {
  if (typeof value === "string") {
    return {
      order: value ? [value] : [],
      only: [],
      ignore: [],
    };
  }

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return {
    ...value,
    ...parseDefaults(openRouterProviderDefaults, value),
  };
}

type PortablePresetTarget = {
  promptTemplate?: unknown;
  localNetworkMode?: unknown;
  localNetworkTimeoutSec?: unknown;
  openrouterProvider?: unknown;
};

export function normalizePortablePreset(preset: PortablePresetTarget): void {
  if (Array.isArray(preset.promptTemplate)) {
    preset.promptTemplate = normalizePromptTemplate(preset.promptTemplate);
  }

  normalizeLocalNetworkSettings(preset);
  const migratedProvider = migrateOpenRouterProvider(preset.openrouterProvider);
  if (migratedProvider) {
    preset.openrouterProvider = parseDefaults(
      openRouterProviderDefaults,
      migratedProvider,
    );
  }
}

function normalizeOllamaSettings(data: ProviderDatabaseTarget): void {
  const isCloud =
    data.aiModel === "ollama-cloud" || data.subModel === "ollama-cloud";
  assignDefaultIfMissing(
    data,
    "ollamaModelSource",
    isCloud ? "cloud" : "local",
  );
  assignDefaultIfMissing(data, "ollamaRequestFormat", LLMFormat.Ollama);

  if (isCloud && !data.ollamaCloudModel) {
    data.ollamaCloudModel = data.ollamaModel;
    data.ollamaCloudModelName = data.ollamaModelName;
  }

  assignDefaultIfMissing(data, "ollamaSubModel", data.ollamaModel);
  assignDefaultIfMissing(data, "ollamaSubModelName", data.ollamaModelName);
  assignDefaultIfMissing(data, "ollamaCloudSubModel", data.ollamaCloudModel);
  assignDefaultIfMissing(
    data,
    "ollamaCloudSubModelName",
    data.ollamaCloudModelName,
  );
}

export function normalizeProviderDatabaseSettings(
  data: ProviderDatabaseTarget,
): void {
  const migratedProvider = migrateOpenRouterProvider(data.openrouterProvider);
  const scalarDefaults = parseDefaults(providerScalarDefaults, data);
  applyProviderScalarDefaults(data, scalarDefaults);
  const nestedDefaults = parseDefaults(providerNestedDefaults, {
    ...data,
    openrouterProvider: migratedProvider,
  });
  applyProviderNestedDefaults(data, nestedDefaults);
  const currentCustom = objectProperty(data, "customColorScheme");
  const customSchemeDefault =
    data.colorSchemeName === "custom" ? data.colorScheme : defaultColorScheme;
  const customColorScheme = mergeDefaults(
    colorSchemeDefaults,
    currentCustom ?? customSchemeDefault,
  );
  data.customColorScheme = customColorScheme;
  assignDefaultIfMissing(
    data,
    "openrouterSubRequestModel",
    data.openrouterRequestModel,
  );
  assignDefaultIfMissing(
    data,
    "nanogptSubRequestModel",
    data.nanogptRequestModel,
  );
  assignDefaultIfMissing(
    data,
    "nanogptSubRequestModelName",
    data.nanogptRequestModelName,
  );
  assignDefaultIfMissing(data, "nanogptSubProvider", data.nanogptProvider);
  assignDefaultIfMissing(
    data,
    "nanogptSubUseSubscriptionEndpoint",
    data.nanogptUseSubscriptionEndpoint,
  );
  assignDefaultIfMissing(
    data,
    "customProxySubRequestModel",
    data.customProxyRequestModel,
  );
  normalizeLocalNetworkSettings(data);
  assignDefaultIfMissing(data, "regex", []);
  assignDefaultIfMissing(data, "reverseProxyOobaArgs", {
    mode: "instruct",
  });
  assignDefaultIfMissing(data, "additionalParams", []);
  normalizeOllamaSettings(data);
}
