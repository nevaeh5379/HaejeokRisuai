import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { z } from "zod";

import {
  LLMFlags,
  LLMProvider,
  LLMFormat,
  LLMTokenizer,
  ProviderNames,
  OpenAIParameters,
  ClaudeParameters,
  type LLMModel,
  GPT5XHighParameters,
  applyGeminiThinkingLevel,
} from "./types";
import { fetchNative } from "../core/globalApi.svelte";
import { customV3ProviderMetaStore } from "../plugins/apiV3/providerStore";
import { LLMModels, LLMModelsMap } from "./modelCatalog";

// Re-export catalog and types for backwards compatibility
export { LLMModels };
export {
  LLMFlags,
  LLMProvider,
  LLMFormat,
  LLMTokenizer,
  ProviderNames,
  OpenAIParameters,
  ClaudeParameters,
};
export type { LLMModel };

const googleDynamicSchema = z.strictObject({
  models: z
    .array(
      z.strictObject({
        name: z.string(),
        displayName: z.string().optional(),
        supportedGenerationMethods: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

const anthropicDynamicSchema = z.strictObject({
  data: z
    .array(
      z.strictObject({
        id: z.string(),
        display_name: z.string(),
      }),
    )
    .optional(),
});

const openaiDynamicSchema = z.strictObject({
  data: z.array(z.strictObject({ id: z.string() })),
});

/**
 * Checks whether a model id (or internal id) is already registered in the
 * catalog or its dynamic index.
 * 모델 id(또는 내부 id)가 카탈로그 또는 동적 인덱스에 이미 등록되어
 * 있는지 확인함.
 *
 * @param id - Model identifier to check. 확인할 모델 식별자.
 * @returns `true` when the model is already registered.
 * 이미 등록되어 있으면 `true`.
 */
function isModelRegistered(id: string): boolean {
  return (
    LLMModelsMap.has(id) ||
    LLMModels.some((model) => model.id === id || model.internalID === id)
  );
}

/**
 * Strips the leading `models/` namespace from a Google model name.
 * Google 모델 이름의 접두사 `models/` 네임스페이스를 제거함.
 *
 * @param name - Raw Google model name. 원시 Google 모델 이름.
 * @returns Name without the namespace prefix. 네임스페이스 접두사가
 * 제거된 이름.
 */
function stripModelsNamespace(name: string): string {
  return name.startsWith("models/") ? name.replace("models/", "") : name;
}

type GoogleDynamicModelEntry = NonNullable<
  z.infer<typeof googleDynamicSchema>["models"]
>[number];

/**
 * Builds a dynamic Google Cloud `LLMModel` entry from a validated API record.
 * 검증된 API 레코드에서 동적 Google Cloud `LLMModel` 항목을 생성함.
 *
 * @param model - Validated Google model metadata. 검증된 Google 모델 메타데이터.
 * @param id - Model id with `models/` prefix stripped. `models/` 접두사가 제거된 모델 id.
 * @returns Dynamic `LLMModel` entry. 동적 `LLMModel` 항목.
 */
function buildGoogleDynamicModel(
  model: GoogleDynamicModelEntry,
  id: string,
): LLMModel {
  const displayName = model.displayName || id;
  return {
    id: "dynamic_google_" + id,
    name: displayName,
    shortName: displayName,
    fullName: displayName,
    internalID: id,
    provider: LLMProvider.GoogleCloud,
    format: LLMFormat.GoogleCloud,
    flags: [
      LLMFlags.hasImageInput,
      LLMFlags.poolSupported,
      LLMFlags.hasAudioInput,
      LLMFlags.hasVideoInput,
      LLMFlags.hasStreaming,
      LLMFlags.requiresAlternateRole,
      LLMFlags.geminiThinking,
    ],
    parameters: [
      "thinking_tokens",
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.GoogleCloud,
  };
}

/**
 * Registers dynamic Google Cloud models from the Generative Language API.
 * Generative Language API에서 동적 Google Cloud 모델을 등록함.
 *
 * @param accessToken - Google OAuth access token. Google OAuth 액세스 토큰.
 */
async function registerGoogleDynamicModels(
  accessToken: string,
): Promise<void> {
  const res = await fetchNative(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${accessToken}`,
    {
      method: "GET",
    },
  );
  let parsed: z.ZodSafeParseResult<z.infer<typeof googleDynamicSchema>>;
  try {
    parsed = googleDynamicSchema.safeParse(await res.json());
  } catch {
    return;
  }
  if (!parsed.success) return;

  for (const model of parsed.data.models ?? []) {
    if (!model.supportedGenerationMethods?.includes("generateContent")) {
      continue;
    }

    const id = stripModelsNamespace(model.name);
    if (isModelRegistered(id)) continue;

    const dynamicModel = buildGoogleDynamicModel(model, id);
    LLMModels.push(dynamicModel);
    LLMModelsMap.set(dynamicModel.id, dynamicModel);
  }
}

/**
 * Registers dynamic Anthropic models from the Anthropic models API.
 * Anthropic 모델 API에서 동적 Anthropic 모델을 등록함.
 *
 * @param apiKey - Anthropic API key. Anthropic API 키.
 */
async function registerAnthropicDynamicModels(
  apiKey: string,
): Promise<void> {
  const res = await fetchNative("https://api.anthropic.com/v1/models", {
    method: "GET",
    headers: {
      "anthropic-version": "2023-06-01",
      "x-api-key": apiKey,
    },
  });

  let parsed: z.ZodSafeParseResult<z.infer<typeof anthropicDynamicSchema>>;
  try {
    parsed = anthropicDynamicSchema.safeParse(await res.json());
  } catch {
    return;
  }
  if (!parsed.success) return;

  for (const model of parsed.data.data ?? []) {
    const dynamicId = `dynamic_anthropic_${model.id}`;
    if (isModelRegistered(model.id)) continue;

    const dynamicModel: LLMModel = {
      name: model.display_name || model.id,
      id: dynamicId,
      shortName: model.display_name || model.id,
      fullName: model.display_name || model.id,
      internalID: model.id,
      provider: LLMProvider.Anthropic,
      format: LLMFormat.Anthropic,
      flags: [
        LLMFlags.hasImageInput,
        LLMFlags.hasFirstSystemPrompt,
        LLMFlags.hasStreaming,
        LLMFlags.claudeThinking,
        LLMFlags.claudeAdaptiveThinking,
      ],
      parameters: [...ClaudeParameters, "thinking_tokens"],
      tokenizer: LLMTokenizer.Claude,
      recommended: true,
    };
    LLMModels.push(dynamicModel);
    LLMModelsMap.set(dynamicModel.id, dynamicModel);
  }
}

/**
 * Registers dynamic OpenAI `gpt-` models (plus Response API variants) from
 * the OpenAI models API.
 * OpenAI 모델 API에서 동적 OpenAI `gpt-` 모델(Response API 변형 포함)을
 * 등록함.
 *
 * @param apiKey - OpenAI API key. OpenAI API 키.
 */
async function registerOpenAIDynamicModels(apiKey: string): Promise<void> {
  const res = await fetchNative(`https://api.openai.com/v1/models`, {
    method: "GET",
    headers: {
      Authorization: "Bearer " + apiKey,
    },
  });
  let parsed: z.ZodSafeParseResult<z.infer<typeof openaiDynamicSchema>>;
  try {
    parsed = openaiDynamicSchema.safeParse(await res.json());
  } catch {
    throw new Error("Invaild Openai Model Response");
  }
  if (!parsed.success) throw new Error("Invaild Openai Model Response");

  let i = 0;
  for (const model of parsed.data.data) {
    if (isModelRegistered(model.id)) continue;
    if (!model.id.startsWith("gpt-")) continue;

    i++;

    const a: LLMModel = {
      id: model.id,
      internalID: model.id,
      name: model.id,
      shortName: model.id,
      fullName: model.id,
      provider: LLMProvider.OpenAI,
      format: LLMFormat.OpenAICompatible,
      flags: [
        LLMFlags.hasStreaming,
        LLMFlags.OAICompletionTokens,
        LLMFlags.hasFullSystemPrompt,
        LLMFlags.hasImageInput,
        LLMFlags.DeveloperRole,
      ],
      parameters: GPT5XHighParameters,
      tokenizer: LLMTokenizer.tiktokenO200Base,
      recommended: i < 8,
    };

    const responseApiModel: LLMModel = {
      ...a,
      format: LLMFormat.OpenAIResponseAPI,
      flags: [...a.flags, LLMFlags.hasPrefill],
      id: `${a.id}-response-api`,
      name: `${a.name} (Response API)`,
      fullName: `${a.fullName ?? a.name} (Response API)`,
      recommended: false,
    };

    LLMModels.push(a, responseApiModel);
    LLMModelsMap.set(a.id, a);
    LLMModelsMap.set(responseApiModel.id, responseApiModel);
  }
}

export async function registerModelDynamic() {
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "dynamicModelRegistry",
    "google",
    "claudeAPIKey",
    "openAIKey",
  ]);
  if (!settings.dynamicModelRegistry) return;

  //google
  if (settings.google?.accessToken) {
    try {
      await registerGoogleDynamicModels(settings.google.accessToken);
    } catch (error) {
      console.error("Error fetching Google models", error);
    }
  }

  //Anthropic
  if (settings.claudeAPIKey) {
    try {
      await registerAnthropicDynamicModels(settings.claudeAPIKey);
    } catch (error) {
      console.error("Error fetching Anthropic models", error);
    }
  }

  if (settings.openAIKey) {
    try {
      await registerOpenAIDynamicModels(settings.openAIKey);
    } catch {
      void 0;
    }
  }
}

declare global {
  var registerModelDynamic: () => Promise<void>;
}

//testing purpose only, not used in production
globalThis.registerModelDynamic = registerModelDynamic;

export interface ModelInfoContext {
  customModels?: SettingFields["customModels"];
  preset?: Pick<PresetFields, "enableCustomFlags" | "customFlags"> | null;
}

/**
 * Resolves model metadata synchronously from the static catalog and optional
 * caller-supplied custom model/preset context.
 * 정적 카탈로그와 호출자가 전달한 사용자 정의 모델/프리셋 컨텍스트로 모델 메타데이터를 동기 조회함.
 *
 * @param id - Model identifier to resolve. 조회할 모델 식별자.
 * @param context - Optional custom models and active preset flags. 선택적 사용자 정의 모델 및 활성 프리셋 플래그.
 * @returns Resolved model metadata. 조회된 모델 메타데이터.
 */
export function getModelInfo(
  id?: string | null,
  context?: ModelInfoContext,
): LLMModel {
  return applyGeminiThinkingLevel(resolveModelInfo(id, context));
}

/**
 * Resolves model metadata while reading custom models and active preset flags
 * directly from SQL storage.
 * SQL 저장소에서 사용자 정의 모델과 활성 프리셋 플래그를 직접 읽어 모델 메타데이터를 조회함.
 *
 * @param id - Model identifier to resolve. 조회할 모델 식별자.
 * @returns Resolved model metadata. 조회된 모델 메타데이터.
 */
export async function getModelInfoAsync(
  id?: string | null,
): Promise<LLMModel> {
  const sql = await getSqlStorage();
  const [customModels, preset] = await Promise.all([
    sql.setting.get("customModels"),
    readActivePresetFlagContext(sql),
  ]);
  return getModelInfo(id, { customModels, preset });
}

/**
 * Reads the active (or first) preset's custom flag fields for model info
 * resolution, returning `null` when no preset exists.
 * 모델 정보 조회에 필요한 활성(또는 최초) 프리셋의 사용자 정의 플래그
 * 필드를 읽으며, 프리셋이 없으면 `null`을 반환함.
 *
 * @param sql - Active SQL storage handle. 활성 SQL 저장소 핸들.
 * @returns Preset flag fields with id, or `null`.
 * id가 포함된 프리셋 플래그 필드 또는 `null`.
 */
async function readActivePresetFlagContext(
  sql: Awaited<ReturnType<typeof getSqlStorage>>,
): Promise<Pick<PresetFields, "enableCustomFlags" | "customFlags"> | null> {
  const active = await sql.preset.active.get();
  const targetId =
    active?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ??
    null;
  if (!targetId) return null;
  return await sql.preset.read(targetId, "enableCustomFlags", "customFlags");
}

/**
 * Builds the placeholder model metadata returned for a missing id.
 * id가 없을 때 반환하는 자리표시자 모델 메타데이터를 만듦.
 *
 * @returns Unknown-model metadata. 알 수 없는 모델 메타데이터.
 */
function unknownModelInfo(): LLMModel {
  return {
    id: "",
    name: "Unknown",
    shortName: "Unknown",
    fullName: "Unknown",
    internalID: "",
    provider: LLMProvider.AsIs,
    format: LLMFormat.OpenAICompatible,
    flags: [],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Unknown,
  };
}

/**
 * Builds metadata for a prefixed catalog id (e.g. `hf:::name`), stripping
 * the prefix for the display fields.
 * 접두사가 붙은 카탈로그 id(예: `hf:::name`)의 메타데이터를 만들고,
 * 표시 필드에서는 접두사를 제거함.
 *
 * @param options - Prefix, provider, format, and tokenizer settings.
 * 접두사, 공급자, 형식, 토크나이저 설정.
 * @returns Resolved model metadata. 해석된 모델 메타데이터.
 */
function prefixedModelInfo(options: {
  id: string;
  prefix: string;
  provider: LLMProvider;
  format: LLMFormat;
  tokenizer: LLMTokenizer;
}): LLMModel {
  const { id, prefix, provider, format, tokenizer } = options;
  const withoutPrefix = id.replace(prefix, "");
  return {
    id,
    name: withoutPrefix,
    shortName: withoutPrefix,
    fullName: withoutPrefix,
    internalID: withoutPrefix,
    provider,
    format,
    flags: [],
    parameters: OpenAIParameters,
    tokenizer,
  };
}

/**
 * Finds a catalog model by id, memoizing the hit, and applies the active
 * preset's custom flag override when enabled.
 * id로 카탈로그 모델을 찾고 적중을 메모이제이션하며, 활성 프리셋의
 * 사용자 정의 플래그 재정의가 켜져 있으면 적용함.
 *
 * @param id - Model identifier to resolve. 조회할 모델 식별자.
 * @param context - Optional preset context. 선택적 프리셋 컨텍스트.
 * @returns Resolved model, or `undefined` when not found.
 * 해석된 모델이며, 찾지 못하면 `undefined`.
 */
function findCatalogModelInfo(
  id: string,
  context?: ModelInfoContext,
): LLMModel | undefined {
  let found = LLMModelsMap.get(id);
  if (!found) {
    found = LLMModels.find((model) => model.id === id);
    if (found) LLMModelsMap.set(id, found);
  }

  if (!found) return undefined;
  if (context?.preset?.enableCustomFlags) {
    return {
      ...found,
      flags: context.preset.customFlags,
    };
  }

  return { ...found };
}

/**
 * Builds metadata for an `xcustom:::` id from caller-supplied custom models.
 * `xcustom:::` id에 대해 호출자가 제공한 사용자 정의 모델로 메타데이터를
 * 만듦.
 *
 * @param id - Custom model id. 사용자 정의 모델 id.
 * @param context - Optional custom model context. 선택적 사용자 정의 모델 컨텍스트.
 * @returns Resolved model, or `undefined` when not found.
 * 해석된 모델이며, 찾지 못하면 `undefined`.
 */
function findXCusttomModelInfo(
  id: string,
  context?: ModelInfoContext,
): LLMModel | undefined {
  const customModels = context?.customModels ?? [];
  const found = customModels.find((model) => model.id === id);
  if (!found) return undefined;
  return {
    id: found.id,
    name: found.name,
    shortName: found.name,
    fullName: found.name,
    internalID: found.internalId || found.name || found.id,
    provider: LLMProvider.AsIs,
    format: found.format,
    flags: found.flags,
    parameters: [
      "temperature",
      "top_p",
      "frequency_penalty",
      "presence_penalty",
      "repetition_penalty",
      "min_p",
      "top_a",
      "top_k",
      "thinking_tokens",
    ],
    tokenizer: found.tokenizer,
  };
}

/**
 * Builds the fallback metadata for ids that match no known source.
 * 어떤 알려진 소스와도 일치하지 않는 id에 대한 대체 메타데이터를
 * 만듦.
 *
 * @param id - Unresolved model id. 해석되지 못한 모델 id.
 * @returns Fallback model metadata. 대체 모델 메타데이터.
 */
function fallbackModelInfo(id: string): LLMModel {
  return {
    id,
    name: id,
    shortName: id,
    fullName: id,
    internalID: id,
    provider: LLMProvider.AsIs,
    format: LLMFormat.OpenAICompatible,
    flags: [],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Unknown,
  };
}

function resolveModelInfo(
  id?: string | null,
  context?: ModelInfoContext,
): LLMModel {
  if (!id) return unknownModelInfo();

  const catalog = findCatalogModelInfo(id, context);
  if (catalog) return catalog;

  if (id.startsWith("hf:::")) {
    return prefixedModelInfo({
      id,
      prefix: "hf:::",
      provider: LLMProvider.WebLLM,
      format: LLMFormat.WebLLM,
      tokenizer: LLMTokenizer.Local,
    });
  }
  if (id.startsWith("horde:::")) {
    return prefixedModelInfo({
      id,
      prefix: "horde:::",
      provider: LLMProvider.Horde,
      format: LLMFormat.Horde,
      tokenizer: LLMTokenizer.Unknown,
    });
  }
  if (id.startsWith("xcustom:::")) {
    const custom = findXCusttomModelInfo(id, context);
    if (custom) return custom;
  }

  if (id.startsWith("pluginmodel:::")) {
    const pluginModel = customV3ProviderMetaStore.find(
      (model) => model.id === id,
    );
    if (pluginModel) return pluginModel;
  }

  return fallbackModelInfo(id);
}

export interface GetModelListGroup {
  providerName: string;
  models: LLMModel[];
}

export function getModelList(arg?: {
  recommendedOnly?: boolean;
  groupedByProvider?: false;
}): LLMModel[];
export function getModelList(arg: {
  recommendedOnly?: boolean;
  groupedByProvider: true;
}): GetModelListGroup[];
export function getModelList(
  arg: {
    recommendedOnly?: boolean;
    groupedByProvider?: boolean;
  } = {},
): LLMModel[] | GetModelListGroup[] {
  const models = arg.recommendedOnly
    ? LLMModels.filter((model) => model.recommended)
    : LLMModels;

  if (arg.groupedByProvider) return groupModelsByProvider(models);

  const result = models === LLMModels ? [...models] : models;
  for (const model of customV3ProviderMetaStore) result.push(model);

  return result;
}

/**
 * Groups models by provider display name, keeping As-Is/NanoGPT models in
 * their own `@as-is` groups and appending the live plugin group last.
 * 모델을 공급자 표시 이름별로 그룹화하고, As-Is/NanoGPT 모델은 전용
 * `@as-is` 그룹에 두고 라이브 플러그인 그룹을 마지막으로 추가함.
 *
 * @param models - Models to group. 그룹화할 모델.
 * @returns Provider groups in insertion order. 삽입 순서대로 정렬된 공급자 그룹.
 */
function groupModelsByProvider(models: LLMModel[]): GetModelListGroup[] {
  const group: GetModelListGroup[] = [];
  const groupMap = new Map<string, GetModelListGroup>();
  for (const model of models) {
    if (
      model.provider === LLMProvider.AsIs ||
      model.provider === LLMProvider.NanoGPT
    ) {
      group.push({
        providerName: "@as-is",
        models: [model],
      });
      continue;
    }

    const providerName = ProviderNames.get(model.provider) || "Unknown";
    let targetGroup = groupMap.get(providerName);
    if (!targetGroup) {
      targetGroup = {
        providerName,
        models: [],
      };
      groupMap.set(providerName, targetGroup);
      group.push(targetGroup);
    }
    targetGroup.models.push(model);
  }

  const pluginGroup: GetModelListGroup = {
    providerName: "Plugins",
    models: customV3ProviderMetaStore,
  };
  if (pluginGroup.models.length > 0) group.push(pluginGroup);

  return group;
}