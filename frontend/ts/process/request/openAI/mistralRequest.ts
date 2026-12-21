import { z } from "zod";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import * as m from "src/paraglide/messages";
import {
  DEFAULT_MISTRAL_API_URL,
  decodeMistralResponse,
  formatMistralMessages,
} from "@risuai/chat-core/mistralProvider.ts";
import { globalFetch } from "src/ts/core/globalApi.svelte";

import { LLMFormat } from "src/ts/model/modellist";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import { tryExecuteNodeProvider } from "../nodeProviderExecutor";
import { applyParameters } from "../shared";
import type { OpenAIChatExtra } from "./types";
import { getLocalNetworkRequestOptions } from "./shared";

export function resolveMistralRequestUrl(customURL?: string): string {
  return customURL ?? DEFAULT_MISTRAL_API_URL;
}

export function shouldUseNodeMistralTransport(requestURL: string): boolean {
  return requestURL === DEFAULT_MISTRAL_API_URL;
}
export async function requestMistral(
  arg: RequestDataArgumentExtended,
  formatedChat: OpenAIChatExtra[],
): Promise<requestDataResponse> {
  const sql = await getSqlStorage();
  const reformatedChat = formatMistralMessages(formatedChat);
  const requestURL = resolveMistralRequestUrl(arg.customURL);
  const [mistralKey, networkOptions] = await Promise.all([
    sql.setting.get("mistralKey"),
    getLocalNetworkRequestOptions(requestURL),
  ]);
  const apiKey = arg.key ?? mistralKey ?? "";

  const body = await applyParameters(
    {
      model: arg.modelInfo.internalID || arg.aiModel,
      messages: reformatedChat,
      safe_prompt: false,
      max_tokens: arg.maxTokens,
    },
    ["temperature", "presence_penalty", "frequency_penalty", "top_p"],
    {},
    arg.mode,
    { modelId: arg.modelInfo.id },
  );
  const headers = {
    Authorization: "Bearer " + apiKey,
  };
  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({ url: requestURL, body, headers }),
    };
  }

  if (shouldUseNodeMistralTransport(requestURL)) {
    const remote = await tryExecuteNodeProvider(
      LLMFormat.Mistral,
      {
        body: z.json().parse(body),
        apiKey,
        httpErrorPrefix: m.errors_httpError(),
      },
      arg.abortSignal,
    );
    if (remote) return remote;
  }

  const response = await globalFetch(requestURL, {
    body,
    headers,
    abortSignal: arg.abortSignal,
    chatId: arg.chatId,
    interceptor: "mistral",
    networkRoute: networkOptions.networkRoute,
    requestTimeoutMs: networkOptions.requestTimeoutMs,
  });
  return decodeMistralResponse(
    response.ok,
    response.data,
    m.errors_httpError(),
  );
}
