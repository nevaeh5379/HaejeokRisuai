import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { normalizeOpenAIProviderMessages } from "@risuai/chat-core/openAIProvider.ts";
import { prepareOpenAILogitBias } from "./biasPreparation";
import { prepareOpenAIProviderMessages } from "./messagePreparation";
import { requestMistral } from "./mistralRequest";
import { prepareModernOpenAIRequest } from "./modernRequestPreparation";
import { requestHTTPOpenAI } from "./nonStreamingTransport";
import { requestOpenAIStreamingTransport } from "./streamingTransport";

import { LLMFlags, LLMFormat } from "src/ts/model/modellist";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import type { OpenAIChatExtra } from "./types";
export { requestOpenAIResponseAPI, __testResponsesAPI } from "./responses";
export { requestHTTPOpenAI } from "./nonStreamingTransport";
export { requestOpenAILegacyInstruct } from "./legacyInstruct";
export async function requestOpenAI(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "gptVisionQuality",
    "newOAIHandle",
    "reverseProxyOobaMode",
  ]);
  const aiModel = arg.aiModel;
  let formatedChat = await prepareOpenAIProviderMessages(
    formated as OpenAIChatExtra[],
    settings.gptVisionQuality ?? "low",
  );

  formatedChat = normalizeOpenAIProviderMessages(formatedChat, {
    newOAIHandle: settings.newOAIHandle ?? true,
    deepSeekPrefix: arg.modelInfo.flags.includes(LLMFlags.deepSeekPrefix),
    deepSeekThinkingInput: arg.modelInfo.flags.includes(
      LLMFlags.deepSeekThinkingInput,
    ),
    reverseProxyOobaMode:
      aiModel === "reverse_proxy" && (settings.reverseProxyOobaMode ?? false),
    developerRole: arg.modelInfo.flags.includes(LLMFlags.DeveloperRole),
  });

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
