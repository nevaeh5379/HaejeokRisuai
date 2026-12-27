import { z } from "zod";
import type {
  ProviderModelOverride,
} from "@risuai/protocol/domain/database.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import {
  PRESET_SETTING_KEYS,
  type PresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type {
  PresetFields,
  PresetUpdate,
} from "@risuai/protocol/domain/preset.ts";
import {
  LLMFormat,
  type LLMModel,
  type LLMProvider,
} from "src/ts/model/modellist";

/** Root setting keys displayed by the bot settings page. 봇 설정 페이지에 표시되는 루트 설정 키들. */
export const botSettingKeys = [
  "nanogptUseSubscriptionEndpoint",
  "nanogptSubUseSubscriptionEndpoint",
  "nanogptRequestModel",
  "nanogptRequestModelName",
  "nanogptProvider",
  "nanogptSubRequestModel",
  "nanogptSubRequestModelName",
  "nanogptSubProvider",
  "nanogptKey",
  "nanogptSubscriptionState",
  "useStreaming",
  "vertexAccessToken",
  "vertexAccessTokenExpires",
  "useLegacyGUI",
  "streamGeminiThoughts",
  "reverseProxyOobaMode",
  "doNotChangeSeperateModels",
  "hideApiKey",
  "google",
  "vertexClientEmail",
  "vertexPrivateKey",
  "vertexRegion",
  "openAIKey",
  "claudeAPIKey",
  "openrouterKey",
  "customTokenizer",
  "ollamaURL",
  "ollamaModel",
  "ollamaModelSource",
  "ollamaModelName",
  "ollamaSubModel",
  "ollamaSubModelName",
  "ollamaInputMode",
  "ollamaCloudModel",
  "ollamaCloudModelName",
  "ollamaCloudSubModel",
  "ollamaCloudSubModelName",
  "ollamaApiKey",
  "ollamaRequestFormat",
  "ollamaThinkingMode",
  "mistralKey",
  "cohereAPIKey",
  "novelai",
  "novellistAPI",
  "mancerHeader",
  "hordeConfig",
  "echoMessage",
  "echoDelay",
] as const satisfies readonly (keyof SettingFields)[];

/** A single bot setting key. 봇 설정 키 하나. */
export type BotSettingKey = (typeof botSettingKeys)[number];

/** Bot settings with fields that are optional in storage widened to required. 저장소에서 선택적인 필드를 필수로 넓힌 봇 설정. */
export type BotSettings = Omit<
  Pick<SettingFields, BotSettingKey>,
  "mistralKey" | "echoMessage" | "echoDelay"
> & {
  mistralKey: string;
  echoMessage: string;
  echoDelay: number;
};

/** Role of an auxiliary model override. 보조 모델 재정의의 역할. */
export type OverrideRole = "memory" | "emotion" | "translate" | "otherAx";

/** Auxiliary feature roles. 보조 기능 역할들. */
export const FEATURE_ROLES = ["memory", "emotion", "translate", "otherAx"] as const;

/** Role addressed by a provider model selector. 프로바이더 모델 선택기가 다루는 역할. */
export type ProviderRole = "main" | "sub" | OverrideRole;

/** Provider model override with every bound string field defined. 바인딩된 모든 문자열 필드가 정의된 프로바이더 모델 재정의. */
export type NormalizedProviderOverride = {
  ollamaModel: string;
  ollamaModelName: string;
  ollamaCloudModel: string;
  ollamaCloudModelName: string;
  openrouterRequestModel: string;
  customProxyRequestModel: string;
  nanogptRequestModel: string;
  nanogptRequestModelName: string;
  nanogptProvider: string;
  nanogptUseSubscriptionEndpoint?: boolean;
};

/** Preset settings whose provider overrides and identity fields are normalized for template bindings. 템플릿 바인딩을 위해 프로바이더 재정의와 식별 필드가 정규화된 프리셋 설정. */
export type BotPresetSettings = Omit<PresetSettings, "providerModelOverrides"> & {
  id: string;
  name: string;
  image: string;
  providerModelOverrides: Record<OverrideRole, NormalizedProviderOverride>;
};

/** NanoGPT input mode for a provider role. 프로바이더 역할에 대한 NanoGPT 입력 모드. */
export type NanoGPTInputMode = "list" | "manual";

/** Preset fields read when loading the active preset. 활성 프리셋을 로드할 때 읽는 프리셋 필드들. */
export const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

/** Every key that may appear in a preset update patch. 프리셋 업데이트 패치에 나타날 수 있는 모든 키. */
export const ALL_PRESET_UPDATE_KEYS: ReadonlyArray<keyof PresetUpdate> = [
  ...PRESET_SETTING_KEYS,
  "name",
  "image",
];

/**
 * Returns a string field, falling back to an empty string when absent.
 * 문자열 필드를 반환하며, 없으면 빈 문자열로 대체함.
 *
 * @param value - Optional string value. 선택적 문자열 값.
 * @returns The value, or an empty string. 값 또는 빈 문자열.
 */
function stringOrEmpty(value: string | undefined): string {
  return value ?? "";
}

/**
 * Creates an empty normalized provider override.
 * 빈 정규화 프로바이더 재정의를 만듭니다.
 *
 * @returns Normalized override with all string fields empty. 모든 문자열 필드가 비어 있는 정규화 재정의.
 */
function emptyProviderOverride(): NormalizedProviderOverride {
  return {
    ollamaModel: "",
    ollamaModelName: "",
    ollamaCloudModel: "",
    ollamaCloudModelName: "",
    openrouterRequestModel: "",
    customProxyRequestModel: "",
    nanogptRequestModel: "",
    nanogptRequestModelName: "",
    nanogptProvider: "",
  };
}

/**
 * Normalizes a provider model override so template bindings always have string values.
 * 템플릿 바인딩이 항상 문자열 값을 갖도록 프로바이더 모델 재정의를 정규화함.
 *
 * @param override - Stored override that may omit string fields. 문자열 필드가 생략될 수 있는 저장된 재정의.
 * @returns Override with all bound string fields defined. 바인딩된 모든 문자열 필드가 정의된 재정의.
 */
export function normalizeProviderOverride(
  override?: ProviderModelOverride,
): NormalizedProviderOverride {
  if (override === undefined) return emptyProviderOverride();
  return {
    ollamaModel: stringOrEmpty(override.ollamaModel),
    ollamaModelName: stringOrEmpty(override.ollamaModelName),
    ollamaCloudModel: stringOrEmpty(override.ollamaCloudModel),
    ollamaCloudModelName: stringOrEmpty(override.ollamaCloudModelName),
    openrouterRequestModel: stringOrEmpty(override.openrouterRequestModel),
    customProxyRequestModel: stringOrEmpty(override.customProxyRequestModel),
    nanogptRequestModel: stringOrEmpty(override.nanogptRequestModel),
    nanogptRequestModelName: stringOrEmpty(override.nanogptRequestModelName),
    nanogptProvider: stringOrEmpty(override.nanogptProvider),
    nanogptUseSubscriptionEndpoint: override.nanogptUseSubscriptionEndpoint,
  };
}

/**
 * Normalizes loaded preset settings and identity fields for safe two-way template bindings.
 * 안전한 양방향 템플릿 바인딩을 위해 로드된 프리셋 설정과 식별 필드를 정규화함.
 *
 * @param settings - Raw preset settings loaded from SQL storage. SQL 저장소에서 로드한 원시 프리셋 설정.
 * @param meta - Optional identity fields (`id`, `name`, `image`) for the preset. 프리셋의 선택적 식별 필드(`id`, `name`, `image`).
 * @returns Preset settings with normalized identity fields and provider overrides. 식별 필드와 프로바이더 재정의가 정규화된 프리셋 설정.
 */
export function normalizePresetSettings(
  settings: PresetSettings,
  meta?: { id?: string; name?: string; image?: string },
): BotPresetSettings {
  return {
    ...settings,
    id: meta?.id ?? "",
    name: meta?.name ?? "",
    image: meta?.image ?? "",
    providerModelOverrides: {
      memory: normalizeProviderOverride(settings.providerModelOverrides.memory),
      emotion: normalizeProviderOverride(settings.providerModelOverrides.emotion),
      translate: normalizeProviderOverride(settings.providerModelOverrides.translate),
      otherAx: normalizeProviderOverride(settings.providerModelOverrides.otherAx),
    },
  };
}

/**
 * Creates fresh default values for the settings displayed by this page.
 * 이 페이지에 표시되는 설정의 새 기본값을 생성함.
 *
 * @returns Default bot settings values. 기본 봇 설정 값.
 */
export function createBotSettingsDefaults(): BotSettings {
  return {
    nanogptUseSubscriptionEndpoint: false,
    nanogptSubUseSubscriptionEndpoint: false,
    nanogptRequestModel: "",
    nanogptRequestModelName: "",
    nanogptProvider: "",
    nanogptSubRequestModel: "",
    nanogptSubRequestModelName: "",
    nanogptSubProvider: "",
    nanogptKey: "",
    nanogptSubscriptionState: "",
    useStreaming: false,
    vertexAccessToken: "",
    vertexAccessTokenExpires: 0,
    useLegacyGUI: false,
    streamGeminiThoughts: false,
    reverseProxyOobaMode: false,
    doNotChangeSeperateModels: false,
    hideApiKey: false,
    google: { accessToken: "", projectId: "" },
    vertexClientEmail: "",
    vertexPrivateKey: "",
    vertexRegion: "",
    openAIKey: "",
    claudeAPIKey: "",
    openrouterKey: "",
    customTokenizer: "",
    ollamaURL: "",
    ollamaModel: "",
    ollamaModelSource: "local",
    ollamaModelName: "",
    ollamaSubModel: "",
    ollamaSubModelName: "",
    ollamaInputMode: "list",
    ollamaCloudModel: "",
    ollamaCloudModelName: "",
    ollamaCloudSubModel: "",
    ollamaCloudSubModelName: "",
    ollamaApiKey: "",
    ollamaRequestFormat: LLMFormat.Ollama,
    ollamaThinkingMode: "auto",
    mistralKey: "",
    cohereAPIKey: "",
    novelai: { token: "", model: "" },
    novellistAPI: "",
    mancerHeader: "",
    hordeConfig: { apiKey: "", model: "", softPrompt: "" },
    echoMessage: "",
    echoDelay: 0,
  };
}

/**
 * Reports whether a provider role is an auxiliary feature role.
 * 프로바이더 역할이 보조 기능 역할인지 보고함.
 *
 * @param role - Provider role to classify. 분류할 프로바이더 역할.
 * @returns Whether the role is an auxiliary feature role. 보조 기능 역할인지 여부.
 */
export function isFeatureProviderRole(role: ProviderRole): boolean {
  switch (role) {
    case "memory":
    case "emotion":
    case "translate":
    case "otherAx":
      return true;
    case "main":
    case "sub":
      return false;
  }
}

/**
 * Returns the normalized provider override for a feature role.
 * 기능 역할에 대한 정규화 프로바이더 재정의를 반환함.
 *
 * @param preset - Normalized preset settings. 정규화된 프리셋 설정.
 * @param role - Provider role to look up. 조회할 프로바이더 역할.
 * @returns Override for feature roles, or `undefined` for main and sub. 기능 역할의 재정의, main과 sub이면 `undefined`.
 */
export function getProviderModelOverride(
  preset: BotPresetSettings,
  role: ProviderRole,
): NormalizedProviderOverride | undefined {
  switch (role) {
    case "memory":
      return preset.providerModelOverrides.memory;
    case "emotion":
      return preset.providerModelOverrides.emotion;
    case "translate":
      return preset.providerModelOverrides.translate;
    case "otherAx":
      return preset.providerModelOverrides.otherAx;
    case "main":
    case "sub":
      return undefined;
  }
}

/**
 * Returns the NanoGPT model identifier for a provider role.
 * 프로바이더 역할에 대한 NanoGPT 모델 식별자를 반환함.
 *
 * @param settings - Bot settings. 봇 설정.
 * @param preset - Normalized preset settings. 정규화된 프리셋 설정.
 * @param role - Provider role to look up. 조회할 프로바이더 역할.
 * @returns Model identifier for the role. 역할의 모델 식별자.
 */
export function getNanoGPTModel(
  settings: BotSettings,
  preset: BotPresetSettings,
  role: ProviderRole,
): string {
  switch (role) {
    case "main":
      return settings.nanogptRequestModel;
    case "sub":
      return settings.nanogptSubRequestModel;
    case "memory":
      return preset.providerModelOverrides.memory.nanogptRequestModel;
    case "emotion":
      return preset.providerModelOverrides.emotion.nanogptRequestModel;
    case "translate":
      return preset.providerModelOverrides.translate.nanogptRequestModel;
    case "otherAx":
      return preset.providerModelOverrides.otherAx.nanogptRequestModel;
  }
}

/**
 * Returns the NanoGPT display name for a provider role.
 * 프로바이더 역할에 대한 NanoGPT 표시 이름을 반환함.
 *
 * @param settings - Bot settings. 봇 설정.
 * @param preset - Normalized preset settings. 정규화된 프리셋 설정.
 * @param role - Provider role to look up. 조회할 프로바이더 역할.
 * @returns Display name for the role. 역할의 표시 이름.
 */
export function getNanoGPTModelName(
  settings: BotSettings,
  preset: BotPresetSettings,
  role: ProviderRole,
): string {
  switch (role) {
    case "main":
      return settings.nanogptRequestModelName;
    case "sub":
      return settings.nanogptSubRequestModelName;
    case "memory":
      return preset.providerModelOverrides.memory.nanogptRequestModelName;
    case "emotion":
      return preset.providerModelOverrides.emotion.nanogptRequestModelName;
    case "translate":
      return preset.providerModelOverrides.translate.nanogptRequestModelName;
    case "otherAx":
      return preset.providerModelOverrides.otherAx.nanogptRequestModelName;
  }
}

/**
 * Derives the initial NanoGPT input mode from whether a model lacks a display name.
 * 표시 이름이 없는 모델이 있는지 여부로부터 초기 NanoGPT 입력 모드를 도출함.
 *
 * @param settings - Bot settings. 봇 설정.
 * @param preset - Normalized preset settings. 정규화된 프리셋 설정.
 * @param role - Provider role to inspect. 검사할 프로바이더 역할.
 * @returns Initial input mode for the role. 역할의 초기 입력 모드.
 */
export function initialNanoGPTInputMode(
  settings: BotSettings,
  preset: BotPresetSettings,
  role: ProviderRole,
): NanoGPTInputMode {
  const model = getNanoGPTModel(settings, preset, role);
  const modelName = getNanoGPTModelName(settings, preset, role);
  return model !== "" && modelName === "" ? "manual" : "list";
}

/**
 * Reports whether a provider role uses the NanoGPT subscription endpoint.
 * 프로바이더 역할이 NanoGPT 구독 엔드포인트를 사용하는지 보고함.
 *
 * @param settings - Bot settings. 봇 설정.
 * @param preset - Normalized preset settings. 정규화된 프리셋 설정.
 * @param role - Provider role to inspect. 검사할 프로바이더 역할.
 * @returns Whether the subscription endpoint is effective for the role. 역할에 대해 구독 엔드포인트가 적용되는지 여부.
 */
export function getEffectiveNanoGPTSubscription(
  settings: BotSettings,
  preset: BotPresetSettings,
  role: ProviderRole,
): boolean {
  if (role === "main") return settings.nanogptUseSubscriptionEndpoint;
  if (role === "sub") return settings.nanogptSubUseSubscriptionEndpoint;
  const override = getProviderModelOverride(preset, role);
  if (override === undefined) return settings.nanogptSubUseSubscriptionEndpoint;
  return override.nanogptUseSubscriptionEndpoint ?? settings.nanogptSubUseSubscriptionEndpoint;
}

/**
 * Clears the NanoGPT selection fields for a provider role.
 * 프로바이더 역할의 NanoGPT 선택 필드를 비웁니다.
 *
 * @param settings - Bot settings to mutate. 변경할 봇 설정.
 * @param preset - Normalized preset settings to mutate. 변경할 정규화 프리셋 설정.
 * @param role - Provider role whose selection is cleared. 선택을 비울 프로바이더 역할.
 */
export function clearNanoGPTSelection(
  settings: BotSettings,
  preset: BotPresetSettings,
  role: ProviderRole,
): void {
  switch (role) {
    case "main":
      settings.nanogptRequestModel = "";
      settings.nanogptRequestModelName = "";
      settings.nanogptProvider = "";
      return;
    case "sub":
      settings.nanogptSubRequestModel = "";
      settings.nanogptSubRequestModelName = "";
      settings.nanogptSubProvider = "";
      return;
    case "memory":
    case "emotion":
    case "translate":
    case "otherAx": {
      const override = getProviderModelOverride(preset, role);
      if (override !== undefined) {
        override.nanogptRequestModel = "";
        override.nanogptRequestModelName = "";
        override.nanogptProvider = "";
      }
      return;
    }
  }
}

/**
 * Sets a feature override's subscription flag and clears its NanoGPT selection.
 * 기능 재정의의 구독 플래그를 설정하고 NanoGPT 선택을 비웁니다.
 *
 * @param override - Feature override to mutate. 변경할 기능 재정의.
 * @param enabled - Subscription endpoint flag value. 구독 엔드포인트 플래그 값.
 */
export function applyFeatureNanoGPTSubscription(
  override: NormalizedProviderOverride,
  enabled: boolean,
): void {
  override.nanogptUseSubscriptionEndpoint = enabled;
  override.nanogptRequestModel = "";
  override.nanogptRequestModelName = "";
  override.nanogptProvider = "";
}

/**
 * Collects the model identifiers configured by the active preset.
 * 활성 프리셋에서 설정된 모델 식별자들을 수집함.
 *
 * @param aiModel - Main model identifier. 메인 모델 식별자.
 * @param subModel - Sub model identifier. 서브 모델 식별자.
 * @param seperateModelsForAxModels - Whether auxiliary models are separated. 보조 모델이 분리되어 있는지 여부.
 * @param seperateModels - Auxiliary model identifiers. 보조 모델 식별자들.
 * @returns Configured model identifiers. 설정된 모델 식별자들.
 */
export function collectConfiguredModelIds(
  aiModel: string,
  subModel: string,
  seperateModelsForAxModels: boolean,
  seperateModels: PresetSettings["seperateModels"],
): string[] {
  const ids = [aiModel, subModel];
  if (!seperateModelsForAxModels) return ids;
  for (const key of FEATURE_ROLES) {
    const modelId = seperateModels[key];
    if (modelId !== "") ids.push(modelId);
  }
  return ids;
}

/**
 * Adds a model's provider to a provider set.
 * 모델의 프로바이더를 프로바이더 집합에 추가함.
 *
 * @param providers - Provider set to add to. 추가할 프로바이더 집합.
 * @param model - Model metadata. 모델 메타데이터.
 */
function addProviderFromModel(providers: Set<LLMProvider>, model: LLMModel): void {
  providers.add(model.provider);
}

/**
 * Collects the providers used by the main, sub, and auxiliary models.
 * 메인, 서브, 보조 모델에서 사용하는 프로바이더들을 수집함.
 *
 * @param modelInfo - Main model metadata. 메인 모델 메타데이터.
 * @param subModelInfo - Sub model metadata. 서브 모델 메타데이터.
 * @param configuredIds - Configured model identifiers. 설정된 모델 식별자들.
 * @param resolveModelInfo - Resolves metadata for a model identifier. 모델 식별자에 대한 메타데이터를 조회하는 함수.
 * @returns Set of providers in use. 사용하는 프로바이더 집합.
 */
export function collectActiveProviders(
  modelInfo: LLMModel,
  subModelInfo: LLMModel,
  configuredIds: readonly string[],
  resolveModelInfo: (modelId: string) => LLMModel,
): Set<LLMProvider> {
  const providers = new Set<LLMProvider>();
  addProviderFromModel(providers, modelInfo);
  addProviderFromModel(providers, subModelInfo);
  for (const modelId of configuredIds) {
    if (modelId !== "") addProviderFromModel(providers, resolveModelInfo(modelId));
  }
  return providers;
}

/**
 * Parses a numeric format value, restricted to an allowed set of formats.
 * 숫자 형식 값을 파싱하되 허용된 형식 집합으로 제한함.
 *
 * @param value - Numeric string from a select control. 선택 컨트롤에서 온 숫자 문자열.
 * @param allowed - Formats accepted for the control. 해당 컨트롤에서 허용되는 형식들.
 * @returns Matching format, or the first allowed format when there is no match. 일치하는 형식, 없으면 첫 번째 허용 형식.
 */
export function parseAllowedLLMFormat(
  value: string,
  allowed: readonly [LLMFormat, ...LLMFormat[]],
): LLMFormat {
  const parsed = Number(value);
  for (const format of allowed) {
    if (format === parsed) return format;
  }
  return allowed[0];
}

/** Schema for a bias import file. 편향 가져오기 파일의 스키마. */
const biasImportSchema = z.array(z.tuple([z.string(), z.number()]));

/**
 * Parses a bias import file, returning `null` when it is not a valid bias list.
 * 편향 가져오기 파일을 파싱하며, 유효한 편향 목록이 아니면 `null`을 반환함.
 *
 * @param text - Raw file text. 원시 파일 텍스트.
 * @returns Parsed bias pairs, or `null` when invalid. 파싱된 편향 쌍, 유효하지 않으면 `null`.
 */
export function parseBiasImport(text: string): [string, number][] | null {
  const parsed: unknown = JSON.parse(text);
  const result = biasImportSchema.safeParse(parsed);
  if (!result.success) return null;
  return result.data;
}

/**
 * Finds keys whose JSON serialization differs between two snapshots.
 * 두 스냅샷 사이에서 JSON 직렬화가 다른 키들을 찾음.
 *
 * @param previous - Previous snapshot. 이전 스냅샷.
 * @param current - Current snapshot. 현재 스냅샷.
 * @param keys - Keys to compare. 비교할 키들.
 * @returns Changed keys in the order given. 주어진 순서대로 변경된 키들.
 */
export function findChangedKeys<T extends object, K extends keyof T>(
  previous: T,
  current: T,
  keys: readonly K[],
): K[] {
  const changed: K[] = [];
  for (const key of keys) {
    if (JSON.stringify(previous[key]) !== JSON.stringify(current[key])) {
      changed.push(key);
    }
  }
  return changed;
}

/**
 * Assigns one changed preset field into an update patch.
 * 변경된 프리셋 필드 하나를 업데이트 패치에 기록함.
 *
 * @param patch - Partial preset update being assembled. 조립 중인 부분 프리셋 업데이트.
 * @param key - Field key to assign. 기록할 필드 키.
 * @param value - Current field value. 현재 필드 값.
 */
function assignPresetUpdateField<K extends keyof PresetUpdate>(
  patch: PresetUpdate,
  key: K,
  value: BotPresetSettings[K],
): void {
  patch[key] = value;
}

/**
 * Builds a preset update patch containing only the changed keys.
 * 변경된 키만 포함하는 프리셋 업데이트 패치를 만듭니다.
 *
 * @param current - Current preset snapshot. 현재 프리셋 스냅샷.
 * @param changedKeys - Keys that changed since the last save. 마지막 저장 이후 변경된 키들.
 * @returns Patch with only the changed keys. 변경된 키만 있는 패치.
 */
export function buildPresetUpdatePatch(
  current: BotPresetSettings,
  changedKeys: readonly (keyof PresetUpdate)[],
): PresetUpdate {
  const patch: PresetUpdate = {};
  for (const key of changedKeys) {
    assignPresetUpdateField(patch, key, current[key]);
  }
  return patch;
}
