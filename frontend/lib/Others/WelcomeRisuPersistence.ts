import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { StorageProfileFactory, type StorageProfileRepository } from "src/ts/storage/runtime/storageProfile";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { isNodeServer } from "src/ts/core/platform";
import { changeLanguage } from "src/lang";
import { WELCOME_USABLE_LANGS } from "./WelcomeRisuConfig";

/** Values collected by the onboarding quick setup flow. 온보딩 빠른 설정 흐름에서 수집한 값입니다. */
export interface WelcomeSetupState {
  username: string;
  selectedProvider: string;
  modelName: string;
  customURL: string;
  apiKey: string;
  maxContext: number;
  maxResponse: number;
  chatLang: number;
  langCodeState: string;
  storageMode: "local" | "remote";
}

/**
 * Extracts a safe message string from an unknown thrown value.
 * 알 수 없는 예외 값에서 안전한 메시지 문자열을 추출합니다.
 *
 * @param error - Thrown value to inspect. 검사할 예외 값입니다.
 * @param fallback - Message used when no message is available. 메시지가 없을 때 사용할 문구입니다.
 * @returns Error message text. 오류 메시지 문자열입니다.
 */
export function getWelcomeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = error.message;
    if (typeof message === "string" && message) {
      return message;
    }
  }
  if (typeof error === "string" && error) {
    return error;
  }
  return fallback;
}


/**
 * Loads or detects the onboarding language and applies it.
 * 온보딩 언어를 불러오거나 감지한 뒤 적용합니다.
 *
 * @returns The selected language code. 선택된 언어 코드입니다.
 */
export async function initializeWelcomeLanguage(): Promise<string> {
  const sql = await getSqlStorage();
  const storedLang = await sql.setting.get("language");
  const browserLang = navigator.language.split("-")[0];
  const targetLang =
    storedLang ||
    (WELCOME_USABLE_LANGS.includes(browserLang) ? browserLang : "ko");
  await sql.setting.set("language", targetLang);
  await changeLanguage(targetLang);
  return targetLang;
}

/**
 * Loads the active persona name, falling back to the first listed persona.
 * 활성 페르소나 이름을 불러오며 없으면 첫 번째 페르소나를 사용합니다.
 *
 * @returns Active persona name or null when none exists. 활성 페르소나 이름 또는 없을 때 null입니다.
 */
export async function loadInitialWelcomePersonaName(): Promise<string | null> {
  const sql = await getSqlStorage();
  const active = await sql.persona.active.get();
  if (active) {
    const persona = await active.get();
    return persona.name || null;
  }
  const personas = await sql.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return personas.at(0)?.name ?? null;
}

/**
 * Loads the active preset token limits, falling back to the first preset.
 * 활성 프리셋 토큰 제한을 불러오며 없으면 첫 번째 프리셋을 사용합니다.
 *
 * @returns Optional context and response token limits. 선택적 컨텍스트 및 응답 토큰 제한입니다.
 */
export async function loadInitialWelcomePresetLimits(): Promise<{
  maxContext?: number;
  maxResponse?: number;
}> {
  const sql = await getSqlStorage();
  const active = await sql.preset.active.get();
  let targetId: string | null = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first.at(0)?.id ?? null;
  }
  if (!targetId) {
    return {};
  }
  const raw = await sql.preset.read(targetId, "maxContext", "maxResponse");
  const settings = createPresetSettings(raw);
  return {
    maxContext: settings.maxContext,
    maxResponse: settings.maxResponse,
  };
}

/**
 * Updates the active preset, or the first preset when none is active.
 * 활성 프리셋을 갱신하며 활성 프리셋이 없으면 첫 번째 프리셋을 갱신합니다.
 *
 * @param patch - Preset fields to update. 갱신할 프리셋 필드입니다.
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스입니다.
 */
export async function updateActiveWelcomePreset(
  patch: PresetUpdate,
  storage?: ISqlStorage,
): Promise<void> {
  if (Object.keys(patch).length === 0) {
    return;
  }
  const sql = storage ?? (await getSqlStorage());
  let active = await sql.preset.active.get();
  if (!active) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    const firstId = first.at(0)?.id;
    if (!firstId) {
      return;
    }
    active = sql.preset.ref(firstId);
  }
  await active.update(patch);
}

/**
 * Applies the chosen username to the active persona.
 * 선택한 사용자 이름을 활성 페르소나에 적용합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param username - Raw username input. 원본 사용자 이름 입력값입니다.
 */
async function applyUsername(sql: ISqlStorage, username: string): Promise<void> {
  const trimmedUsername = username.trim();
  if (!trimmedUsername) {
    return;
  }
  const active = await sql.persona.active.get();
  if (active) {
    await active.update({ name: trimmedUsername });
    return;
  }
  const created = await sql.persona.create(trimmedUsername);
  await sql.persona.active.set(created.id);
}

/**
 * Maps an OpenAI API model name to Risu's registry identifier.
 * OpenAI API 모델 이름을 Risu 레지스트리 식별자로 변환합니다.
 *
 * @param apiModel - API model slug. API 모델 슬러그입니다.
 * @returns Registry model identifier. 레지스트리 모델 식별자입니다.
 */
function mapOpenAiModel(apiModel: string): string {
  if (apiModel === "gpt-4o") {
    return "gpt4o";
  }
  if (apiModel === "gpt-4o-mini") {
    return "gpt4om";
  }
  return apiModel;
}

/**
 * Maps an app language code to the translator language code.
 * 앱 언어 코드를 번역기 언어 코드로 변환합니다.
 *
 * @param language - App language code. 앱 언어 코드입니다.
 * @returns Translator language code. 번역기 언어 코드입니다.
 */
function mapTranslatorLanguage(language: string): string {
  if (language === "zh-Hant") {
    return "zh-TW";
  }
  if (language === "cn") {
    return "zh";
  }
  return language;
}

/**
 * Configures Claude settings and returns preset fields.
 * Claude 설정을 구성하고 프리셋 필드를 반환합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param model - Trimmed model name. 정리된 모델 이름입니다.
 * @param apiKey - Trimmed API key. 정리된 API 키입니다.
 * @returns Preset patch for Claude. Claude용 프리셋 패치입니다.
 */
async function configureClaude(
  sql: ISqlStorage,
  model: string,
  apiKey: string,
): Promise<PresetUpdate> {
  const targetModel = model || "claude-sonnet-4-6";
  if (apiKey) {
    await sql.setting.set("claudeAPIKey", apiKey);
  }
  await sql.setting.set("claudeCachingExperimental", true);
  return { aiModel: targetModel, subModel: targetModel };
}

/**
 * Configures OpenAI settings and returns preset fields.
 * OpenAI 설정을 구성하고 프리셋 필드를 반환합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param model - Trimmed model name. 정리된 모델 이름입니다.
 * @param apiKey - Trimmed API key. 정리된 API 키입니다.
 * @returns Preset patch for OpenAI. OpenAI용 프리셋 패치입니다.
 */
async function configureOpenAi(
  sql: ISqlStorage,
  model: string,
  apiKey: string,
): Promise<PresetUpdate> {
  const targetModel = mapOpenAiModel(model || "gpt-4o");
  if (apiKey) {
    await sql.setting.set("openAIKey", apiKey);
  }
  return { aiModel: targetModel, subModel: targetModel };
}

/**
 * Configures Gemini settings and returns preset fields.
 * Gemini 설정을 구성하고 프리셋 필드를 반환합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param model - Trimmed model name. 정리된 모델 이름입니다.
 * @param apiKey - Trimmed API key. 정리된 API 키입니다.
 * @returns Preset patch for Gemini. Gemini용 프리셋 패치입니다.
 */
async function configureGemini(
  sql: ISqlStorage,
  model: string,
  apiKey: string,
): Promise<PresetUpdate> {
  const targetModel = model || "gemini-2.5-flash";
  if (apiKey) {
    const google = (await sql.setting.get("google")) ?? {
      accessToken: "",
      projectId: "",
    };
    await sql.setting.set("google", { ...google, accessToken: apiKey });
  }
  return { aiModel: targetModel, subModel: targetModel };
}

/**
 * Configures OpenRouter settings and returns preset fields.
 * OpenRouter 설정을 구성하고 프리셋 필드를 반환합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param model - Trimmed model name. 정리된 모델 이름입니다.
 * @param apiKey - Trimmed API key. 정리된 API 키입니다.
 * @returns Preset patch for OpenRouter. OpenRouter용 프리셋 패치입니다.
 */
async function configureOpenRouter(
  sql: ISqlStorage,
  model: string,
  apiKey: string,
): Promise<PresetUpdate> {
  const targetModel = model || "anthropic/claude-sonnet-4.6";
  if (apiKey) {
    await sql.setting.set("openrouterKey", apiKey);
  }
  return {
    aiModel: "openrouter",
    subModel: "openrouter",
    openrouterRequestModel: targetModel,
    openrouterSubRequestModel: targetModel,
  };
}

/**
 * Configures reverse proxy settings and returns preset fields.
 * 리버스 프록시 설정을 구성하고 프리셋 필드를 반환합니다.
 *
 * @param url - Trimmed endpoint URL. 정리된 엔드포인트 URL입니다.
 * @param model - Trimmed model name. 정리된 모델 이름입니다.
 * @param apiKey - Trimmed API key. 정리된 API 키입니다.
 * @returns Preset patch for the reverse proxy. 리버스 프록시용 프리셋 패치입니다.
 */
function configureReverseProxy(
  url: string,
  model: string,
  apiKey: string,
): PresetUpdate {
  const patch: PresetUpdate = {
    aiModel: "reverse_proxy",
    subModel: "reverse_proxy",
  };
  if (url) {
    patch.forceReplaceUrl = url;
  }
  if (model) {
    patch.customProxyRequestModel = model;
    patch.customProxySubRequestModel = model;
  }
  if (apiKey) {
    patch.proxyKey = apiKey;
  }
  return patch;
}

/**
 * Configures Ollama settings and returns preset fields.
 * Ollama 설정을 구성하고 프리셋 필드를 반환합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param url - Trimmed endpoint URL. 정리된 엔드포인트 URL입니다.
 * @param model - Trimmed model name. 정리된 모델 이름입니다.
 * @returns Preset patch for Ollama. Ollama용 프리셋 패치입니다.
 */
async function configureOllama(
  sql: ISqlStorage,
  url: string,
  model: string,
): Promise<PresetUpdate> {
  if (model) {
    await sql.setting.set("ollamaModel", model);
    await sql.setting.set("ollamaSubModel", model);
  }
  if (url) {
    await sql.setting.set("ollamaURL", url);
  }
  await sql.setting.set("ollamaModelSource", "local");
  return { aiModel: "ollama-hosted", subModel: "ollama-hosted" };
}

/**
 * Configures AI Horde settings and returns preset fields.
 * AI Horde 설정을 구성하고 프리셋 필드를 반환합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param apiKey - Trimmed API key. 정리된 API 키입니다.
 * @returns Preset patch for AI Horde. AI Horde용 프리셋 패치입니다.
 */
async function configureHorde(
  sql: ISqlStorage,
  apiKey: string,
): Promise<PresetUpdate> {
  if (apiKey) {
    const horde = (await sql.setting.get("hordeConfig")) ?? {
      apiKey: "",
      model: "",
      softPrompt: "",
    };
    await sql.setting.set("hordeConfig", { ...horde, apiKey });
  }
  return { aiModel: "horde:::auto", subModel: "horde:::auto" };
}

/**
 * Applies provider-specific settings and returns the preset patch.
 * 제공자별 설정을 적용하고 프리셋 패치를 반환합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param state - Current onboarding form state. 현재 온보딩 폼 상태입니다.
 * @returns Provider configuration preset patch. 제공자 구성 프리셋 패치입니다.
 */
async function applyProviderSetup(
  sql: ISqlStorage,
  state: WelcomeSetupState,
): Promise<PresetUpdate> {
  const model = state.modelName.trim();
  const url = state.customURL.trim();
  const apiKey = state.apiKey.trim();
  switch (state.selectedProvider) {
    case "claude":
      return configureClaude(sql, model, apiKey);
    case "openai":
      return configureOpenAi(sql, model, apiKey);
    case "gemini":
      return configureGemini(sql, model, apiKey);
    case "openrouter":
      return configureOpenRouter(sql, model, apiKey);
    case "reverse_proxy":
      return configureReverseProxy(url, model, apiKey);
    case "ollama":
      return configureOllama(sql, url, model);
    case "horde":
      return configureHorde(sql, apiKey);
    default:
      return {};
  }
}

/**
 * Builds token-limit preset fields while enforcing input bounds.
 * 입력 범위를 강제하면서 토큰 제한 프리셋 필드를 생성합니다.
 *
 * @param maxContext - Raw context token input. 원본 컨텍스트 토큰 입력값입니다.
 * @param maxResponse - Raw response token input. 원본 응답 토큰 입력값입니다.
 * @returns Preset patch with bounded token limits. 범위가 제한된 토큰 제한 프리셋 패치입니다.
 */
function buildTokenLimitPatch(
  maxContext: number,
  maxResponse: number,
): PresetUpdate {
  const contextTokens = Number(maxContext);
  const responseTokens = Number(maxResponse);
  return {
    maxContext: Number.isFinite(contextTokens)
      ? Math.min(2_000_000, Math.max(1_000, contextTokens))
      : 16_000,
    maxResponse: Number.isFinite(responseTokens)
      ? Math.min(8_192, Math.max(100, responseTokens))
      : 1_000,
  };
}

/**
 * Applies translation preferences to storage.
 * 번역 환경설정을 저장소에 적용합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param state - Current onboarding form state. 현재 온보딩 폼 상태입니다.
 */
async function applyTranslationSettings(
  sql: ISqlStorage,
  state: WelcomeSetupState,
): Promise<void> {
  if (state.chatLang !== 0) {
    const currentLanguage =
      (await sql.setting.get("language")) || state.langCodeState;
    await sql.setting.set("translator", mapTranslatorLanguage(currentLanguage));
  }
  if (state.chatLang === 1) {
    await sql.setting.set("autoTranslate", true);
    await sql.setting.set("translatorType", "google");
    await sql.setting.set("useAutoTranslateInput", true);
  }
}

/**
 * Persists onboarding quick setup choices into SQL storage.
 * 온보딩 빠른 설정 선택 사항을 SQL 저장소에 저장합니다.
 *
 * @param sql - Storage instance. 저장소 인스턴스입니다.
 * @param state - Current onboarding form state. 현재 온보딩 폼 상태입니다.
 * @param storageProfiles - Storage profile repository. 저장소 프로필 저장소입니다.
 */
export async function persistWelcomeSetup(
  sql: ISqlStorage,
  state: WelcomeSetupState,
  storageProfiles: StorageProfileRepository,
): Promise<void> {
  await applyUsername(sql, state.username);
  const providerPatch = await applyProviderSetup(sql, state);
  const limitPatch = buildTokenLimitPatch(state.maxContext, state.maxResponse);
  await updateActiveWelcomePreset({ ...limitPatch, ...providerPatch }, sql);
  await applyTranslationSettings(sql, state);

  // Persist the storage profile chosen (or defaulted) during onboarding so
  // the next refresh resolves it directly instead of re-probing.
  if (!isNodeServer && state.storageMode === "local") {
    storageProfiles.save(StorageProfileFactory.local());
  }
  await sql.setting.set("didFirstSetup", true);
}
