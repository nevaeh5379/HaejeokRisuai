import { z } from "zod";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  applyOpenAIPostParameterBodyPolicies,
  applyOpenAIPreParameterBodyPolicies,
  buildOpenAIRequestHeaders,
  resolveOpenAIRequestEndpoint,
  resolveOpenAIRequestModel,
  shouldUseOpenAIFlexProcessing,
} from "@risuai/chat-core/openAIProvider.ts";

import { LLMFlags, LLMProvider } from "src/ts/model/modellist";
import { getFreeOpenRouterModels } from "src/ts/model/openrouter";
import { simplifySchema } from "src/ts/util/util";
import { supportsInlayImage } from "../../files/inlays";
import { applyChatTemplate } from "../../templates/chatTemplate";
import { getOpenAIJSONSchema } from "../../templates/jsonSchema";
import {
  resolveRequestCharacter,
  resolveRequestParserContext,
} from "../requestContext";
import type { RequestDataArgumentExtended } from "../requestContracts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import {
  getProviderModeOverride,
  resolveProviderRoleModelForMode,
  resolveProviderRoleSettingForMode,
} from "../providerRoleSettings";
import {
  applyAdditionalParameters,
  applyParameters,
  getAdditionalParameters,
} from "../shared";
import { getLocalNetworkRequestOptions, readPresetFields } from "./shared";
import {
  applyGPT56ChatCachePoints,
  getGPT56PromptCacheKey,
} from "./promptCache";
import type { JsonValue } from "@risuai/protocol/json.ts";
import type { OpenAIChatExtra, OpenAIRequestBody } from "./types";
import type { LocalNetworkRequestOptions } from "./shared";

type PreparedOpenAIRequest = {
  ok: true;
  body: OpenAIRequestBody;
  headers: Record<string, string>;
  replacerURL: string;
  localNetworkOptions: LocalNetworkRequestOptions;
  streamingLocalNetworkOptions: LocalNetworkRequestOptions;
};

type FailedOpenAIRequestPreparation = {
  ok: false;
  error: string;
};

export type OpenAIRequestPreparationResult =
  | PreparedOpenAIRequest
  | FailedOpenAIRequestPreparation;

const MODERN_PRESET_KEYS = [
  "seperateModelsForAxModels",
  "providerModelOverrides",
  "openrouterRequestModel",
  "openrouterSubRequestModel",
  "jsonSchemaEnabled",
  "openrouterProvider",
  "useInstructPrompt",
  "deepseekThinkingType",
  "deepseekReasoningEffort",
  "reverseProxyOobaArgs",
  "proxyRequestModel",
  "proxyKey",
] as const;

const MODERN_SETTING_KEYS = [
  "nanogptRequestModel",
  "nanogptSubRequestModel",
  "nanogptUseSubscriptionEndpoint",
  "nanogptSubUseSubscriptionEndpoint",
  "nanogptProvider",
  "nanogptSubProvider",
  "generationSeed",
  "OAIPrediction",
  "openrouterFallback",
  "openrouterMiddleOut",
  "reverseProxyOobaMode",
  "genTime",
  "autofillRequestUrl",
  "openAIFlexProcessing",
  "openAIKey",
  "nanogptKey",
  "openrouterKey",
  "OaiCompAPIKeys",
] as const;

function toTemplateCharacter(
  char: CharacterFields | character | undefined,
): character | undefined {
  if (!char) return undefined;
  return "chats" in char ? char : { ...char, chats: [], chatFolders: [], chatPage: 0 };
}

async function readModernRequestConfig() {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([...MODERN_SETTING_KEYS]),
    readPresetFields([...MODERN_PRESET_KEYS], sql),
  ]);
  return { sql, settings, preset };
}

type ModernRequestConfig = Awaited<ReturnType<typeof readModernRequestConfig>>;

function resolveModeOverride(
  preset: ModernRequestConfig["preset"],
  arg: RequestDataArgumentExtended,
) {
  return getProviderModeOverride(
    preset?.seperateModelsForAxModels ?? false,
    preset?.providerModelOverrides,
    arg.mode,
  );
}

async function resolveOpenRouterModel(
  preset: ModernRequestConfig["preset"],
  modeOverride: ReturnType<typeof resolveModeOverride>,
  arg: RequestDataArgumentExtended,
): Promise<string> {
  const configured =
    preset?.openrouterRequestModel ?? "openai/gpt-3.5-turbo";
  const subModel = preset?.openrouterSubRequestModel ?? configured;
  const resolved = resolveProviderRoleModelForMode(
    configured,
    subModel,
    arg.mode,
    modeOverride?.openrouterRequestModel,
  );
  if (arg.aiModel === "openrouter" && resolved === "risu/free") {
    return await getFreeOpenRouterModels();
  }
  return resolved;
}

function resolveNanoGPTConfig(
  settings: ModernRequestConfig["settings"],
  modeOverride: ReturnType<typeof resolveModeOverride>,
  arg: RequestDataArgumentExtended,
) {
  const requestModel = settings.nanogptRequestModel ?? "";
  const subRequestModel = settings.nanogptSubRequestModel ?? requestModel;
  const useSubscription = settings.nanogptUseSubscriptionEndpoint ?? false;
  const subUseSubscription =
    settings.nanogptSubUseSubscriptionEndpoint ?? useSubscription;
  const provider = settings.nanogptProvider ?? "";
  const subProvider = settings.nanogptSubProvider ?? provider;
  return {
    requestModel: resolveProviderRoleModelForMode(
      requestModel,
      subRequestModel,
      arg.mode,
      modeOverride?.nanogptRequestModel,
    ),
    useSubscription: resolveProviderRoleSettingForMode(
      useSubscription,
      subUseSubscription,
      arg.mode,
      modeOverride?.nanogptUseSubscriptionEndpoint,
    ),
    provider: resolveProviderRoleSettingForMode(
      provider,
      subProvider,
      arg.mode,
      modeOverride?.nanogptProvider,
    ),
  };
}

async function buildInstructPrompt(
  arg: RequestDataArgumentExtended,
  preset: ModernRequestConfig["preset"],
): Promise<string | undefined> {
  if (arg.aiModel !== "openrouter" || !(preset?.useInstructPrompt ?? false)) {
    return undefined;
  }
  return await applyChatTemplate(arg.formated, {
    currentChar: toTemplateCharacter(await resolveRequestCharacter(arg)),
    chatTarget: arg.triggerTarget,
  });
}

async function buildResponseJsonSchema(
  arg: RequestDataArgumentExtended,
  preset: ModernRequestConfig["preset"],
): Promise<unknown> {
  const enabled = (preset?.jsonSchemaEnabled ?? false) || Boolean(arg.schema);
  if (!enabled || arg.modelInfo.flags.includes(LLMFlags.noStructuredOutput)) {
    return undefined;
  }
  return await getOpenAIJSONSchema(
    arg.schema,
    await resolveRequestParserContext(arg),
  );
}

type PrePolicyBodyOptions = {
  arg: RequestDataArgumentExtended;
  formatedChat: OpenAIChatExtra[];
  config: ModernRequestConfig;
  openRouterRequestModel: string;
  nanoGPTConfig: ReturnType<typeof resolveNanoGPTConfig>;
};

async function buildPrePolicyBody(
  options: PrePolicyBodyOptions,
): Promise<OpenAIRequestBody> {
  const { arg, formatedChat, config, openRouterRequestModel, nanoGPTConfig } =
    options;
  const { settings, preset } = config;
  const initialBody: OpenAIRequestBody = {
    model: resolveOpenAIRequestModel({
      aiModel: arg.aiModel,
      requestModel:
        arg.aiModel === "reverse_proxy" ? arg.modelInfo.internalID : arg.aiModel,
      openRouterRequestModel,
      nanoGPTRequestModel: nanoGPTConfig.requestModel,
      internalID: arg.modelInfo.internalID,
    }),
    messages: formatedChat,
    max_tokens: arg.maxTokens,
    logit_bias: arg.bias,
    stream: false,
  };
  const instructPrompt = await buildInstructPrompt(arg, preset);
  const responseJsonSchema = await buildResponseJsonSchema(arg, preset);
  const policies = applyOpenAIPreParameterBodyPolicies(initialBody, {
    useCompletionTokens: arg.modelInfo.flags.includes(
      LLMFlags.OAICompletionTokens,
    ),
    generationSeed: settings.generationSeed ?? -1,
    responseJsonSchema,
    prediction: settings.OAIPrediction ?? "",
    aiModel: arg.aiModel,
    openRouterFallback: settings.openrouterFallback ?? true,
    openRouterMiddleOut: settings.openrouterMiddleOut ?? false,
    openRouterProvider: preset?.openrouterProvider,
    instructPrompt,
  });
  const mergedBody: OpenAIRequestBody = { ...initialBody, ...policies };
  if (Array.isArray(mergedBody.messages)) {
    const modelName = mergedBody.model ?? "";
    const cachedMessages = applyGPT56ChatCachePoints(
      mergedBody.messages,
      modelName,
    );
    mergedBody.messages = cachedMessages;
    const promptCacheKey = getGPT56PromptCacheKey(
      modelName,
      cachedMessages,
      arg.chatSessionId ?? arg.triggerTarget?.chatId ?? arg.chatId,
    );
    if (promptCacheKey) {
      mergedBody.prompt_cache_key = promptCacheKey;
    }
  }
  return mergedBody;
}

type OpenAIToolDefinitionDraft = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: JsonValue;
  };
};

function buildToolDefinitions(
  arg: RequestDataArgumentExtended,
): OpenAIToolDefinitionDraft[] | undefined {
  if (!arg.tools || arg.tools.length === 0) return undefined;
  return arg.tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: z.json().parse(simplifySchema(tool.inputSchema)),
    },
  }));
}

function shouldRemoveLogitBiasForInlay(
  arg: RequestDataArgumentExtended,
  preset: ModernRequestConfig["preset"],
  aiModel: string,
): boolean {
  return !(
    aiModel.startsWith("gpt") ||
    (aiModel === "reverse_proxy" &&
      ((preset?.proxyRequestModel ?? "").startsWith("gpt") ||
        (preset?.proxyRequestModel === "custom" &&
          (arg.modelInfo.internalID ?? "").startsWith("gpt"))))
  );
}

function buildDeepSeekPolicyOptions(
  arg: RequestDataArgumentExtended,
  preset: ModernRequestConfig["preset"],
) {
  return {
    deepSeekThinkingToggle: arg.modelInfo.flags.includes(
      LLMFlags.deepSeekThinkingToggle,
    ),
    deepSeekThinkingType: preset?.deepseekThinkingType ?? "off",
    deepSeekReasoningEffort: preset?.deepseekReasoningEffort ?? "high",
    multiGen: arg.multiGen,
  };
}

function buildProxyPolicyOptions(
  arg: RequestDataArgumentExtended,
  config: ModernRequestConfig,
  inlayImageSupported: boolean,
) {
  const { settings, preset } = config;
  const aiModel = arg.aiModel;
  return {
    reverseProxyOobaMode:
      aiModel === "reverse_proxy" && (settings.reverseProxyOobaMode ?? false),
    reverseProxyOobaArgs: preset?.reverseProxyOobaArgs ?? { mode: "instruct" },
    removeLogitBiasForInlay:
      inlayImageSupported && shouldRemoveLogitBiasForInlay(arg, preset, aiModel),
  };
}

function buildPostPolicyOptions(
  arg: RequestDataArgumentExtended,
  config: ModernRequestConfig,
  inlayImageSupported: boolean,
) {
  const hasTools = Boolean(arg.tools && arg.tools.length > 0);
  return {
    ...buildDeepSeekPolicyOptions(arg, config.preset),
    ...buildProxyPolicyOptions(arg, config, inlayImageSupported),
    toolDefinitions: buildToolDefinitions(arg),
    hasTools,
    genTime: config.settings.genTime ?? 1,
  };
}

async function applyPostPolicies(
  body: OpenAIRequestBody,
  arg: RequestDataArgumentExtended,
  config: ModernRequestConfig,
): Promise<{ body: OpenAIRequestBody; error: string | null }> {
  const inlayImageSupported = await supportsInlayImage();
  const postPolicies = applyOpenAIPostParameterBodyPolicies(
    body,
    buildPostPolicyOptions(arg, config, inlayImageSupported),
  );
  return { body: { ...body, ...postPolicies.body }, error: postPolicies.error };
}

async function buildModernRequestBody(
  arg: RequestDataArgumentExtended,
  formatedChat: OpenAIChatExtra[],
  config: ModernRequestConfig,
): Promise<{ body: OpenAIRequestBody; error: string | null }> {
  const modeOverride = resolveModeOverride(config.preset, arg);
  const openRouterRequestModel = await resolveOpenRouterModel(
    config.preset,
    modeOverride,
    arg,
  );
  const nanoGPTConfig = resolveNanoGPTConfig(config.settings, modeOverride, arg);
  const initialBody = await buildPrePolicyBody({
    arg,
    formatedChat,
    config,
    openRouterRequestModel,
    nanoGPTConfig,
  });
  const appliedParameters = await applyParameters(
    initialBody,
    arg.modelInfo.parameters,
    {},
    arg.mode,
    { modelId: arg.modelInfo.id },
  );
  const bodyAfterParameters = { ...initialBody, ...appliedParameters };
  return await applyPostPolicies(bodyAfterParameters, arg, config);
}

type ModernHeadersOptions = {
  arg: RequestDataArgumentExtended;
  config: ModernRequestConfig;
  aiModel: string;
  endpoint: ReturnType<typeof resolveOpenAIRequestEndpoint>;
  nanoGPTProvider: string;
};

function buildModernHeaders(
  options: ModernHeadersOptions,
): Record<string, string> {
  const { arg, config, aiModel, endpoint, nanoGPTProvider } = options;
  const { settings, preset } = config;
  return buildOpenAIRequestHeaders({
    aiModel,
    key: arg.key,
    openAIKey: settings.openAIKey ?? "",
    nanoGPTKey: settings.nanogptKey ?? "",
    proxyKey: preset?.proxyKey ?? "",
    openRouterKey: settings.openrouterKey ?? "",
    keyIdentifier: arg.modelInfo.keyIdentifier,
    keyByIdentifier: settings.OaiCompAPIKeys ?? {},
    nanoGPTProvider,
    risuIdentify: endpoint.risuIdentify,
  });
}

function buildModernEndpoint(
  arg: RequestDataArgumentExtended,
  config: ModernRequestConfig,
  endpointOptions: {
    nanoGPTUseSubscriptionEndpoint: boolean;
  },
): { url: string; risuIdentify: boolean } {
  return resolveOpenAIRequestEndpoint({
    aiModel: arg.aiModel,
    customURL: arg.customURL,
    modelEndpoint: arg.modelInfo.endpoint,
    nanoGPTUseSubscriptionEndpoint: endpointOptions.nanoGPTUseSubscriptionEndpoint,
    autofillRequestUrl: config.settings.autofillRequestUrl ?? true,
  });
}

type FinalizeModernRequestOptions = {
  body: OpenAIRequestBody;
  headers: Record<string, string>;
  replacerURL: string;
  arg: RequestDataArgumentExtended;
  config: ModernRequestConfig;
};

async function finalizeModernRequest(
  options: FinalizeModernRequestOptions,
): Promise<OpenAIRequestBody> {
  const { body, headers, replacerURL, arg, config } = options;
  let result = applyAdditionalParameters(
    body,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  if (!arg.useStreaming) result = { ...result, stream: false };
  if (
    (config.settings.openAIFlexProcessing ?? false) &&
    shouldUseOpenAIFlexProcessing({
      aiModel: arg.aiModel,
      url: replacerURL,
      isOpenAIProvider: arg.modelInfo.provider === LLMProvider.OpenAI,
    })
  ) {
    result = { ...result, service_tier: "flex" };
  }
  return result;
}

export async function prepareModernOpenAIRequest(
  arg: RequestDataArgumentExtended,
  formatedChat: OpenAIChatExtra[],
): Promise<OpenAIRequestPreparationResult> {
  const config = await readModernRequestConfig();
  await config.sql.setting.set("cipherChat", false);
  const modeOverride = resolveModeOverride(config.preset, arg);
  const nanoGPTConfig = resolveNanoGPTConfig(config.settings, modeOverride, arg);
  const built = await buildModernRequestBody(arg, formatedChat, config);
  if (built.error) return { ok: false, error: built.error };

  const endpoint = buildModernEndpoint(arg, config, {
    nanoGPTUseSubscriptionEndpoint: nanoGPTConfig.useSubscription,
  });
  const headers = buildModernHeaders({
    arg,
    config,
    aiModel: arg.aiModel,
    endpoint,
    nanoGPTProvider: nanoGPTConfig.provider,
  });
  const body = await finalizeModernRequest({
    body: built.body,
    headers,
    replacerURL: endpoint.url,
    arg,
    config,
  });
  const [localNetworkOptions, streamingLocalNetworkOptions] =
    await Promise.all([
      getLocalNetworkRequestOptions(endpoint.url),
      getLocalNetworkRequestOptions(endpoint.url, undefined, true),
    ]);

  return {
    ok: true,
    body,
    headers,
    replacerURL: endpoint.url,
    localNetworkOptions,
    streamingLocalNetworkOptions,
  };
}
