import { defaultOoba } from "@risuai/protocol/domain/providerDefaults.ts";
import * as m from "src/paraglide/messages";
import { addFetchLog, getFetchData } from "../../core/globalApi.svelte";
import {
  pluginProcess,
  pluginV2,
  type PluginV2ProviderArgument,
} from "../../plugins/plugins.svelte";

import { unstringlizeChat } from "../chat/stringlize";
import { applyChatTemplate } from "../templates/chatTemplate";
import { runTransformers } from "../models/transformers";
import { resolveRequestCharacter } from "./requestContext";
import { toLegacyCharacter } from "../../plugins/legacyObjects";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
  StreamResponseChunk,
} from "./requestContracts";
import {
  applyAdditionalParameters,
  applyParameters,
  getAdditionalParameters,
} from "./shared";
import { readPresetFields } from "./openAI/shared";

type PluginResult = {
  success: boolean;
  content: string | ReadableStream<string>;
};

type PluginProviderFunction = (
  arg: PluginV2ProviderArgument,
  abortSignal?: AbortSignal,
  context?: { chatId?: string },
) => Promise<PluginResult>;

async function readPluginConfig() {
  const preset = await readPresetFields([
    "currentPluginProvider",
    "temperature",
    "PresensePenalty",
    "frequencyPenalty",
  ]);
  if (!preset) {
    return {
      currentPluginProvider: "",
      presetTemperature: 80,
      presencePenalty: 70,
      frequencyPenalty: 70,
    };
  }
  return {
    currentPluginProvider: preset.currentPluginProvider,
    presetTemperature: preset.temperature,
    presencePenalty: preset.PresensePenalty,
    frequencyPenalty: preset.frequencyPenalty,
  };
}

async function buildPluginV2Argument(
  arg: RequestDataArgumentExtended,
): Promise<PluginV2ProviderArgument> {
  const initialArgument = {
    prompt_chat: arg.formated,
    mode: arg.mode,
    bias: [],
    max_tokens: arg.maxTokens,
    frequency_penalty: 0,
    min_p: 0,
    presence_penalty: 0,
    repetition_penalty: 1,
    top_k: 0,
    top_p: 1,
    temperature: 1,
  };
  return await applyParameters(
    initialArgument,
    [
      "frequency_penalty",
      "min_p",
      "presence_penalty",
      "repetition_penalty",
      "top_k",
      "top_p",
      "temperature",
    ],
    {},
    arg.mode,
    { modelId: arg.aiModel },
  );
}

async function invokePluginProvider(
  arg: RequestDataArgumentExtended,
  config: Awaited<ReturnType<typeof readPluginConfig>>,
  v2Function: PluginProviderFunction | undefined,
): Promise<{ result: PluginResult | undefined; providerArg?: PluginV2ProviderArgument }> {
  if (v2Function) {
    const pluginArgument = await buildPluginV2Argument(arg);
    return {
      result: await v2Function(pluginArgument, arg.abortSignal, {
        chatId: arg.chatId,
      }),
      providerArg: pluginArgument,
    };
  }
  return {
    result: await pluginProcess({
      bias: arg.biasString ?? [],
      prompt_chat: arg.formated,
      temperature: config.presetTemperature / 100,
      max_tokens: arg.maxTokens,
      presence_penalty: config.presencePenalty / 100,
      frequency_penalty: config.frequencyPenalty / 100,
    }),
  };
}

async function formatPluginResponse(
  d: PluginResult | undefined,
  responseModel: string,
  logContext: {
    chatId?: string;
    model: string;
    providerArg?: PluginV2ProviderArgument;
  },
): Promise<requestDataResponse> {
  if (!d) {
    return {
      type: "fail",
      result: m.errors_unknownModel(),
      model: responseModel,
    };
  }
  if (!d.success) {
    const failText =
      d.content instanceof ReadableStream
        ? await new Response(d.content).text()
        : d.content;
    if (logContext.chatId && !getFetchData(logContext.chatId)) {
      addFetchLog({
        url: `plugin://${logContext.model}`,
        body: logContext.providerArg ?? {},
        response: failText ?? "",
        success: false,
        chatId: logContext.chatId,
      });
    }
    return {
      type: "fail",
      result: failText,
      model: responseModel,
    };
  }
  if (d.content instanceof ReadableStream) {
    let fullText = "";
    const piper = new TransformStream<string, StreamResponseChunk>({
      transform(chunk, control) {
        fullText += chunk;
        control.enqueue({ "0": fullText });
      },
      flush() {
        if (logContext.chatId && !getFetchData(logContext.chatId)) {
          addFetchLog({
            url: `plugin://${logContext.model}`,
            body: logContext.providerArg ?? {},
            response: fullText,
            success: true,
            chatId: logContext.chatId,
          });
        }
      },
    });
    return {
      type: "streaming",
      result: d.content.pipeThrough(piper),
      model: responseModel,
    };
  }
  if (logContext.chatId && !getFetchData(logContext.chatId)) {
    addFetchLog({
      url: `plugin://${logContext.model}`,
      body: logContext.providerArg ?? {},
      response: d.content ?? "",
      success: true,
      chatId: logContext.chatId,
    });
  }
  return {
    type: "success",
    result: d.content,
    model: responseModel,
  };
}

export async function requestPlugin(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const isV3Model = arg.aiModel.startsWith("pluginmodel:::");
  const responseModel = isV3Model ? arg.aiModel : "custom";
  let currentPluginProvider = "";
  try {
    const config = await readPluginConfig();
    currentPluginProvider = config.currentPluginProvider;
    const model = isV3Model
      ? arg.aiModel.replace("pluginmodel:::", "")
      : currentPluginProvider;

    if (arg.previewBody) {
      return {
        type: "success",
        result: JSON.stringify({
          error: "Plugin is not supported in preview mode",
        }),
      };
    }

    const v2Function = pluginV2.providers.get(model);
    const { result: d, providerArg } = await invokePluginProvider(
      arg,
      config,
      v2Function,
    );
    return await formatPluginResponse(d, responseModel, {
      chatId: arg.chatId,
      model,
      providerArg,
    });
  } catch (error) {
    console.error(error);
    return {
      type: "fail",
      result:
        `Plugin Error from ${currentPluginProvider}: ` +
        JSON.stringify(error),
      model: responseModel,
    };
  }
}

async function readWebLLMConfig() {
  const preset = await readPresetFields(["ooba"]);
  if (!preset) return { ooba: defaultOoba };
  return { ooba: preset.ooba };
}

function buildTransformersParams(
  arg: RequestDataArgumentExtended,
  ooba: typeof defaultOoba,
): Parameters<typeof runTransformers>[2] {
  return {
    temperature: arg.temperature,
    max_new_tokens: arg.maxTokens,
    top_k: ooba.top_k,
    top_p: ooba.top_p,
    repetition_penalty: ooba.repetition_penalty,
    typical_p: ooba.typical_p,
  };
}

function extractTransformersText(
  result: Awaited<ReturnType<typeof runTransformers>>,
): string {
  return typeof result.generated_text === "string"
    ? result.generated_text
    : "";
}

export async function requestWebLLM(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const currentChar = await resolveRequestCharacter(arg);
  const templateChar =
    currentChar && !("chats" in currentChar)
      ? toLegacyCharacter(currentChar, [], [], 0)
      : currentChar;
  const prompt = await applyChatTemplate(arg.formated, {
    currentChar: templateChar,
    chatTarget: arg.triggerTarget,
  });

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        error: "Preview body is not supported for WebLLM",
      }),
    };
  }

  const config = await readWebLLMConfig();
  const transformersParams = buildTransformersParams(arg, config.ooba);
  const finalParams = applyAdditionalParameters(
    transformersParams,
    {},
    await getAdditionalParameters(arg.aiModel),
  );
  const realModel = arg.aiModel.split(":::")[1];
  const v = await runTransformers(prompt, realModel, finalParams);
  return {
    type: "success",
    result: await unstringlizeChat(
      extractTransformersText(v),
      arg.formated,
      currentChar?.name ?? "",
      arg.triggerTarget,
    ),
  };
}
