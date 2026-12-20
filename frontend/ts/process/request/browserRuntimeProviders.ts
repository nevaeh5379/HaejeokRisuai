import { defaultOoba } from "@risuai/protocol/domain/providerDefaults.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { language } from "../../../lang";
import { pluginProcess, pluginV2 } from "../../plugins/plugins.svelte";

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

export async function requestPlugin(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const isV3Model = arg.aiModel.startsWith("pluginmodel:::");
  const responseModel = isV3Model ? arg.aiModel : "custom";
  let currentPluginProvider = "";
  try {
    const sql = await getSqlStorage();
    const activePresetHandle = await sql.preset.active.get();
    const targetPresetId =
      activePresetHandle?.id ??
      (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
      null;
    const preset = targetPresetId
      ? await sql.preset.read(
          targetPresetId,
          "currentPluginProvider",
          "temperature",
          "PresensePenalty",
          "frequencyPenalty",
        )
      : null;
    currentPluginProvider = preset?.currentPluginProvider ?? "";
    const presetTemperature = preset?.temperature ?? 80;
    const presencePenalty = preset?.PresensePenalty ?? 70;
    const frequencyPenalty = preset?.frequencyPenalty ?? 70;
    const formated = arg.formated;
    const maxTokens = arg.maxTokens;
    const bias = arg.biasString;
    const model = isV3Model
      ? arg.aiModel.replace("pluginmodel:::", "")
      : currentPluginProvider;
    const v2Function = pluginV2.providers.get(model);

    if (arg.previewBody) {
      return {
        type: "success",
        result: JSON.stringify({
          error: "Plugin is not supported in preview mode",
        }),
      };
    }

    const d = v2Function
      ? await v2Function(
          (await applyParameters(
            {
              prompt_chat: formated,
              mode: arg.mode,
              bias: [],
              max_tokens: maxTokens,
            },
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
            {
              modelId: arg.aiModel,
            },
          )) as any,
          arg.abortSignal,
        )
      : await pluginProcess({
          bias: bias ?? [],
          prompt_chat: formated,
          temperature: presetTemperature / 100,
          max_tokens: maxTokens,
          presence_penalty: presencePenalty / 100,
          frequency_penalty: frequencyPenalty / 100,
        });

    if (!d) {
      return {
        type: "fail",
        result: language.errors.unknownModel,
        model: responseModel,
      };
    } else if (!d.success) {
      return {
        type: "fail",
        result:
          d.content instanceof ReadableStream
            ? await new Response(d.content).text()
            : d.content,
        model: responseModel,
      };
    } else if (d.content instanceof ReadableStream) {
      let fullText = "";
      const piper = new TransformStream<string, StreamResponseChunk>({
        transform(chunk, control) {
          fullText += chunk;
          control.enqueue({
            "0": fullText,
          });
        },
      });

      return {
        type: "streaming",
        result: d.content.pipeThrough(piper),
        model: responseModel,
      };
    } else {
      return {
        type: "success",
        result: d.content ?? "",
        model: responseModel,
      };
    }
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

export async function requestWebLLM(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const aiModel = arg.aiModel;
  const currentChar = await resolveRequestCharacter(arg);
  const templateChar =
    currentChar && !("chats" in currentChar)
      ? toLegacyCharacter(currentChar, [], [], 0)
      : currentChar;
  const maxTokens = arg.maxTokens;
  const temperature = arg.temperature;
  const realModel = aiModel.split(":::")[1];
  const prompt = await applyChatTemplate(formated, {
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

  const sql = await getSqlStorage();
  const activePresetHandle = await sql.preset.active.get();
  const targetPresetId =
    activePresetHandle?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;
  const preset = targetPresetId
    ? await sql.preset.read(targetPresetId, "ooba")
    : null;
  const ooba = preset?.ooba ?? defaultOoba;
  const transformersParams = {
    temperature: temperature,
    max_new_tokens: maxTokens,
    top_k: ooba.top_k,
    top_p: ooba.top_p,
    repetition_penalty: ooba.repetition_penalty,
    typical_p: ooba.typical_p,
  } as any;

  const finalParams = applyAdditionalParameters(
    transformersParams,
    {},
    await getAdditionalParameters(arg.aiModel),
  );

  const v = await runTransformers(prompt, realModel, finalParams);
  return {
    type: "success",
    result: await unstringlizeChat(
      (v.generated_text as string) ?? "",
      formated,
      currentChar?.name ?? "",
      arg.triggerTarget,
    ),
  };
}
