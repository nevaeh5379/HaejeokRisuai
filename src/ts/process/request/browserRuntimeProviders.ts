import { presetStore } from "src/ts/stores/domain/presetStore.svelte";
import { settingsStore } from "src/ts/stores/domain/settingsStore.svelte";
import { language } from "../../../lang";
import { pluginProcess, pluginV2 } from "../../plugins/plugins.svelte";

import { unstringlizeChat } from "../stringlize";
import { applyChatTemplate } from "../templates/chatTemplate";
import { runTransformers } from "../transformers";
import { resolveRequestCharacter } from "./requestContext";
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
  const db = settingsStore.state;
  const isV3Model = arg.aiModel.startsWith("pluginmodel:::");
  const responseModel = isV3Model ? arg.aiModel : "custom";
  try {
    const formated = arg.formated;
    const maxTokens = arg.maxTokens;
    const bias = arg.biasString;
    const model = isV3Model
      ? arg.aiModel.replace("pluginmodel:::", "")
      : presetStore.state.currentPluginProvider;
    const v2Function = pluginV2.providers.get(model);

    if (arg.previewBody) {
      return {
        type: "success",
        result: JSON.stringify({
          error: "Plugin is not supported in preview mode",
        }),
      };
    }

    if (arg.abortSignal?.aborted) {
      return {
        type: "fail",
        result: "Aborted",
        model: responseModel,
      };
    }

    const pluginPromise = v2Function
      ? v2Function(
          applyParameters(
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
          ) as any,
          arg.abortSignal,
        )
      : pluginProcess({
          bias: bias,
          prompt_chat: formated,
          temperature: presetStore.state.temperature / 100,
          max_tokens: maxTokens,
          presence_penalty: presetStore.state.PresensePenalty / 100,
          frequency_penalty: presetStore.state.frequencyPenalty / 100,
        });

    let d: Awaited<typeof pluginPromise> | undefined;
    if (arg.abortSignal) {
      let onAbort: (() => void) | null = null;
      const abortedSentinel = Symbol("aborted");
      const abortPromise = new Promise<typeof abortedSentinel>((resolve) => {
        if (arg.abortSignal!.aborted) {
          resolve(abortedSentinel);
          return;
        }
        onAbort = () => resolve(abortedSentinel);
        arg.abortSignal!.addEventListener("abort", onAbort, { once: true });
      });
      try {
        const raced = await Promise.race([pluginPromise, abortPromise]);
        if (raced === abortedSentinel) {
          // Ensure a late-resolving plugin stream is cancelled and rejections do not go unhandled.
          void pluginPromise
            .then((late) => {
              if (late?.content instanceof ReadableStream) {
                void late.content.cancel().catch(() => {});
              }
            })
            .catch(() => {});
          return {
            type: "fail",
            result: "Aborted",
            model: responseModel,
          };
        }
        d = raced;
      } finally {
        if (onAbort) {
          arg.abortSignal.removeEventListener("abort", onAbort);
        }
      }
    } else {
      d = await pluginPromise;
    }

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
        `Plugin Error from ${presetStore.state.currentPluginProvider}: ` +
        JSON.stringify(error),
      model: responseModel,
    };
  }
}

export async function requestWebLLM(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const db = settingsStore.state;
  const aiModel = arg.aiModel;
  const currentChar = resolveRequestCharacter(arg);
  const maxTokens = arg.maxTokens;
  const temperature = arg.temperature;
  const realModel = aiModel.split(":::")[1];
  const prompt = applyChatTemplate(formated, {
    currentChar,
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
  const transformersParams = {
    temperature: temperature,
    max_new_tokens: maxTokens,
    top_k: presetStore.state.ooba.top_k,
    top_p: presetStore.state.ooba.top_p,
    repetition_penalty: presetStore.state.ooba.repetition_penalty,
    typical_p: presetStore.state.ooba.typical_p,
  } as any;

  const finalParams = applyAdditionalParameters(
    transformersParams,
    {},
    getAdditionalParameters(arg.aiModel),
  );

  const v = await runTransformers(prompt, realModel, finalParams);
  return {
    type: "success",
    result: unstringlizeChat(
      (v.generated_text as string) ?? "",
      formated,
      currentChar?.name ?? "",
      arg.triggerTarget,
    ),
  };
}
