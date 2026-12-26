import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { normalizeOpenAIProviderMessages } from "@risuai/chat-core/openAIProvider.ts";
import { prepareOpenAILogitBias } from "./biasPreparation";
import { prepareOpenAIProviderMessages } from "./messagePreparation";
import { requestMistral } from "./mistralRequest";
import { prepareModernOpenAIRequest } from "./modernRequestPreparation";
import { requestHTTPOpenAI } from "./nonStreamingTransport";
import { requestOpenAIStreamingTransport } from "./streamingTransport";
import { parseOpenAIChatExtras } from "./schemas";

import { LLMFlags, LLMFormat } from "src/ts/model/modellist";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import type { OpenAIChatExtra } from "./types";
export { requestOpenAIResponseAPI, __testResponsesAPI } from "./responses";
export { requestHTTPOpenAI } from "./nonStreamingTransport";
export { requestOpenAILegacyInstruct } from "./legacyInstruct";

type RequestSettings = {
  gptVisionQuality: string;
  newOAIHandle: boolean;
  reverseProxyOobaMode: boolean;
};

async function prepareNormalizedChat(
  arg: RequestDataArgumentExtended,
  settings: RequestSettings,
): Promise<OpenAIChatExtra[]> {
  const formatedChat = await prepareOpenAIProviderMessages(
    parseOpenAIChatExtras(arg.formated),
    settings.gptVisionQuality,
  );
  return normalizeOpenAIProviderMessages(formatedChat, {
    newOAIHandle: settings.newOAIHandle,
    deepSeekPrefix: arg.modelInfo.flags.includes(LLMFlags.deepSeekPrefix),
    deepSeekThinkingInput: arg.modelInfo.flags.includes(
      LLMFlags.deepSeekThinkingInput,
    ),
    kimiK3PreservedThinking: arg.modelInfo.flags.includes(
      LLMFlags.kimiK3PreservedThinking,
    ),
    reverseProxyOobaMode:
      arg.aiModel === "reverse_proxy" && settings.reverseProxyOobaMode,
    developerRole: arg.modelInfo.flags.includes(LLMFlags.DeveloperRole),
  });
}

async function readRequestSettings(): Promise<RequestSettings> {
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "gptVisionQuality",
    "newOAIHandle",
    "reverseProxyOobaMode",
  ]);
  return {
    gptVisionQuality: settings.gptVisionQuality ?? "low",
    newOAIHandle: settings.newOAIHandle ?? true,
    reverseProxyOobaMode: settings.reverseProxyOobaMode ?? false,
  };
}

export async function requestOpenAI(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const settings = await readRequestSettings();
  const formatedChat = await prepareNormalizedChat(arg, settings);
  arg.bias = await prepareOpenAILogitBias(arg.biasString ?? [], arg.bias);

  console.log(formatedChat);
  if (arg.modelInfo.format === LLMFormat.Mistral) {
    return requestMistral(arg, formatedChat);
  }

  const prepared = await prepareModernOpenAIRequest(arg, formatedChat);
  if (prepared.ok === false) return { type: "fail", result: prepared.error };

  const {
    body,
    headers,
    replacerURL,
    localNetworkOptions,
    streamingLocalNetworkOptions,
  } = prepared;

  if (arg.useStreaming) {
    return requestOpenAIStreamingTransport(
      replacerURL,
      body,
      headers,
      arg,
      streamingLocalNetworkOptions,
    );
  }
  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({ url: replacerURL, body, headers }),
    };
  }
  return requestHTTPOpenAI(
    replacerURL,
    body,
    headers,
    arg,
    localNetworkOptions,
  );
}
