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
import { getLocalNetworkRequestOptions } from "./shared";
import type { OpenAIChatExtra } from "./types";
import type { LocalNetworkRequestOptions } from "./shared";

type PreparedOpenAIRequest = {
  ok: true;
  body: Record<string, any>;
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
  PreparedOpenAIRequest | FailedOpenAIRequestPreparation;

function toTemplateCharacter(
  char: CharacterFields | character | undefined,
): character | undefined {
  if (!char) return undefined;
  return "chats" in char
    ? char
    : { ...char, chats: [], chatFolders: [], chatPage: 0 };
}

export async function prepareModernOpenAIRequest(
  arg: RequestDataArgumentExtended,
  formatedChat: OpenAIChatExtra[],
): Promise<OpenAIRequestPreparationResult> {
  const sql = await getSqlStorage();
  const presetReadKeys = [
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
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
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
    ]),
    (async () => {
      const active = await sql.preset.active.get();
      if (active) {
        return { ...(await active.get(...presetReadKeys)), id: active.id };
      }
      const first = await sql.preset.list({ offset: 0, limit: 1 });
      if (first.length === 0) return null;
      return {
        ...(await sql.preset.read(first[0].id, ...presetReadKeys)),
        id: first[0].id,
      };
    })(),
  ]);
  const aiModel = arg.aiModel;
  const modeOverride = getProviderModeOverride(
    preset?.seperateModelsForAxModels ?? false,
    preset?.providerModelOverrides,
    arg.mode,
  );
  const nanogptRequestModel = settings.nanogptRequestModel ?? "";
  const nanogptSubRequestModel =
    settings.nanogptSubRequestModel ?? nanogptRequestModel;
  const nanogptUseSubscriptionEndpoint =
    settings.nanogptUseSubscriptionEndpoint ?? false;
  const nanogptSubUseSubscriptionEndpoint =
    settings.nanogptSubUseSubscriptionEndpoint ??
    nanogptUseSubscriptionEndpoint;
  const nanogptProvider = settings.nanogptProvider ?? "";
  const nanogptSubProvider = settings.nanogptSubProvider ?? nanogptProvider;

  let openRouterRequestModel = resolveProviderRoleModelForMode(
    preset?.openrouterRequestModel ?? "openai/gpt-3.5-turbo",
    preset?.openrouterSubRequestModel ??
      preset?.openrouterRequestModel ??
      "openai/gpt-3.5-turbo",
    arg.mode,
    modeOverride?.openrouterRequestModel,
  );
  const nanoGPTRequestModel = resolveProviderRoleModelForMode(
    nanogptRequestModel,
    nanogptSubRequestModel,
    arg.mode,
    modeOverride?.nanogptRequestModel,
  );
  const nanoGPTUseSubscriptionEndpoint = resolveProviderRoleSettingForMode(
    nanogptUseSubscriptionEndpoint,
    nanogptSubUseSubscriptionEndpoint,
    arg.mode,
    modeOverride?.nanogptUseSubscriptionEndpoint,
  );
  const nanoGPTProvider = resolveProviderRoleSettingForMode(
    nanogptProvider,
    nanogptSubProvider,
    arg.mode,
    modeOverride?.nanogptProvider,
  );
  if (aiModel === "openrouter" && openRouterRequestModel === "risu/free") {
    openRouterRequestModel = await getFreeOpenRouterModels();
  }

  await sql.setting.set("cipherChat", false);
  let body: Record<string, any> = {
    model: resolveOpenAIRequestModel({
      aiModel,
      requestModel:
        aiModel === "reverse_proxy" ? arg.modelInfo.internalID : aiModel,
      openRouterRequestModel,
      nanoGPTRequestModel,
      internalID: arg.modelInfo.internalID,
    }),
    messages: formatedChat,
    max_tokens: arg.maxTokens,
    logit_bias: arg.bias,
    stream: false,
  };

  const instructPrompt =
    aiModel === "openrouter" && (preset?.useInstructPrompt ?? false)
      ? await applyChatTemplate(arg.formated, {
          currentChar: toTemplateCharacter(await resolveRequestCharacter(arg)),
          chatTarget: arg.triggerTarget,
        })
      : undefined;

  body = applyOpenAIPreParameterBodyPolicies(body, {
    useCompletionTokens: arg.modelInfo.flags.includes(
      LLMFlags.OAICompletionTokens,
    ),
    generationSeed: settings.generationSeed ?? -1,
    responseJsonSchema:
      ((preset?.jsonSchemaEnabled ?? false) || arg.schema) &&
      !arg.modelInfo.flags.includes(LLMFlags.noStructuredOutput)
        ? getOpenAIJSONSchema(
            arg.schema,
            await resolveRequestParserContext(arg),
          )
        : undefined,
    prediction: settings.OAIPrediction ?? "",
    aiModel,
    openRouterFallback: settings.openrouterFallback ?? true,
    openRouterMiddleOut: settings.openrouterMiddleOut ?? false,
    openRouterProvider: preset?.openrouterProvider,
    instructPrompt,
  });

  body = await applyParameters(
    body,
    arg.modelInfo.parameters,
    {},
    arg.mode,
    {
      modelId: arg.modelInfo.id,
    },
  );

  const hasTools = Boolean(arg.tools && arg.tools.length > 0);
  const inlayImageSupported = await supportsInlayImage();
  const postPolicies = applyOpenAIPostParameterBodyPolicies(body, {
    deepSeekThinkingToggle: arg.modelInfo.flags.includes(
      LLMFlags.deepSeekThinkingToggle,
    ),
    deepSeekThinkingType: preset?.deepseekThinkingType ?? "off",
    deepSeekReasoningEffort: preset?.deepseekReasoningEffort ?? "high",
    toolDefinitions:
      hasTools && arg.tools
        ? arg.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: simplifySchema(tool.inputSchema),
            },
          }))
        : undefined,
    reverseProxyOobaMode:
      aiModel === "reverse_proxy" && (settings.reverseProxyOobaMode ?? false),
    reverseProxyOobaArgs: preset?.reverseProxyOobaArgs ?? { mode: "instruct" },
    removeLogitBiasForInlay:
      inlayImageSupported &&
      !(
        aiModel.startsWith("gpt") ||
        (aiModel === "reverse_proxy" &&
          ((preset?.proxyRequestModel ?? "").startsWith("gpt") ||
            (preset?.proxyRequestModel === "custom" &&
              (arg.modelInfo.internalID ?? "").startsWith("gpt"))))
      ),
    multiGen: arg.multiGen,
    hasTools,
    genTime: settings.genTime ?? 1,
  });
  body = postPolicies.body;
  if (postPolicies.error) return { ok: false, error: postPolicies.error };

  const endpoint = resolveOpenAIRequestEndpoint({
    aiModel,
    customURL: arg.customURL,
    modelEndpoint: arg.modelInfo?.endpoint,
    nanoGPTUseSubscriptionEndpoint,
    autofillRequestUrl: settings.autofillRequestUrl ?? true,
  });
  const replacerURL = endpoint.url;

  if (
    (settings.openAIFlexProcessing ?? false) &&
    shouldUseOpenAIFlexProcessing({
      aiModel,
      url: replacerURL,
      isOpenAIProvider: arg.modelInfo.provider === LLMProvider.OpenAI,
    })
  ) {
    body.service_tier = "flex";
  }

  const headers = buildOpenAIRequestHeaders({
    aiModel,
    key: arg.key,
    openAIKey: settings.openAIKey ?? "",
    nanoGPTKey: settings.nanogptKey ?? "",
    proxyKey: preset?.proxyKey ?? "",
    openRouterKey: settings.openrouterKey ?? "",
    keyIdentifier: arg.modelInfo?.keyIdentifier,
    keyByIdentifier: settings.OaiCompAPIKeys ?? {},
    nanoGPTProvider,
    risuIdentify: endpoint.risuIdentify,
  });

  body = applyAdditionalParameters(
    body,
    headers,
    await getAdditionalParameters(aiModel),
  );
  if (!arg.useStreaming) body.stream = false;

  const [localNetworkOptions, streamingLocalNetworkOptions] =
    await Promise.all([
      getLocalNetworkRequestOptions(replacerURL),
      getLocalNetworkRequestOptions(replacerURL, undefined, true),
    ]);

  return {
    ok: true,
    body,
    headers,
    replacerURL,
    localNetworkOptions,
    streamingLocalNetworkOptions,
  };
}
