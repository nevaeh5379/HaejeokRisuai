import { stringifyBoundaryResponse } from "../../boundaries/request";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import * as m from "src/paraglide/messages";
import { LLMFormat } from "src/ts/model/modellist";
import { DEFAULT_OPENAI_RESPONSES_URL } from "@risuai/chat-core/openAIProvider.ts";
import {
  addFetchLog,
  fetchNative,
  globalFetch,
  textifyReadableStream,
} from "src/ts/core/globalApi.svelte";
import { resolveNanoGPTTransportUrl } from "@risuai/chat-core/nanoGPTProvider.ts";

import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import { tryExecuteNodeProviderTransport } from "../nodeProviderExecutor";
import { matchesNodeOllamaCloudEndpoint } from "../ollamaTransport";
import {
  applyAdditionalParameters,
  getAdditionalParameters,
} from "../shared";
import type { LocalNetworkRequestOptions } from "./shared";
import { getLocalNetworkRequestOptions } from "./shared";
import {
  buildResponsesBody,
  buildResponsesHeaders,
  extractResponsesFunctionCalls,
  extractResponsesText,
  getResponsesRequestURL,
  parseResponsesData,
  sanitizeResponsesContinuationItem,
  toExternalResponsesBody,
  appendResponsesToolOutputs,
  type ResponsesRequestBody,
} from "./responsesRequest";
import {
  getResponsesTranStream,
  wrapResponsesToolStream,
} from "./responsesStream";
import type { ResponseFunctionCallItem } from "./types";

export const __testResponsesAPI = {
  buildResponsesBody,
  buildResponsesHeaders,
  extractResponsesText,
  extractResponsesFunctionCalls,
  getResponsesRequestURL,
  getResponsesTranStream,
  sanitizeResponsesContinuationItem,
  toExternalResponsesBody,
};

type ResponsesHttpOptions = {
  requestURL: string;
  body: ResponsesRequestBody;
  headers: Record<string, string>;
  arg: RequestDataArgumentExtended;
  networkOptions: LocalNetworkRequestOptions;
};

type ResponsesNodeTransportPayload = {
  api?: "responses";
  subscription?: boolean;
};

function resolveResponsesNodeTransport(
  requestURL: string,
  format: LLMFormat,
): { format: LLMFormat; payload: ResponsesNodeTransportPayload } | null {
  if (
    requestURL === DEFAULT_OPENAI_RESPONSES_URL &&
    format === LLMFormat.OpenAIResponseAPI
  ) {
    return { format: LLMFormat.OpenAIResponseAPI, payload: {} };
  }
  if (format === LLMFormat.NanoGPT) {
    for (const subscription of [false, true]) {
      if (requestURL === resolveNanoGPTTransportUrl("responses", subscription)) {
        return {
          format: LLMFormat.NanoGPT,
          payload: { api: "responses", subscription },
        };
      }
    }
  }
  if (
    matchesNodeOllamaCloudEndpoint({
      requestURL,
      format,
      api: "responses",
    })
  ) {
    return { format: LLMFormat.Ollama, payload: { api: "responses" } };
  }
  return null;
}

async function retryResponsesRequest(
  options: ResponsesHttpOptions,
  requestRetrys: number,
): Promise<requestDataResponse> {
  let attempt = 1;
  let result = await requestHTTPResponsesAPI(options);
  while (result.type === "fail" && attempt <= requestRetrys) {
    attempt++;
    result = await requestHTTPResponsesAPI(options);
  }
  return result;
}

function incompleteReason(data: {
  incomplete_details?: { reason?: string } | null;
}): string {
  const reason = data.incomplete_details?.reason;
  return reason ? `Incomplete response: ${reason}` : "";
}

async function handleResponsesFunctionCalls(
  data: NonNullable<ReturnType<typeof parseResponsesData>["parsed"]>,
  calls: ResponseFunctionCallItem[],
  options: ResponsesHttpOptions,
  requestRetrys: number,
): Promise<requestDataResponse> {
  const { body, arg } = options;
  body.__lastOutput = data.output ?? [];
  const assistantText = await extractResponsesText(data, arg);
  const prefix = await appendResponsesToolOutputs(
    body,
    calls,
    arg,
    assistantText,
  );
  delete body.__lastOutput;
  const resRec = await retryResponsesRequest(options, requestRetrys);
  if (resRec.type === "success") {
    return {
      type: "success",
      result: prefix ? prefix + "\n\n" + resRec.result : resRec.result,
    };
  }
  return resRec;
}

async function formatParsedResponsesData(
  data: NonNullable<ReturnType<typeof parseResponsesData>["parsed"]>,
  rawText: string,
  options: ResponsesHttpOptions,
  requestRetrys: number,
): Promise<requestDataResponse> {
  const { arg } = options;
  if (data.status === "failed" || data.error) {
    return {
      type: "fail",
      result: data.error ? JSON.stringify(data.error) : rawText,
    };
  }
  if (data.status === "incomplete") {
    const result = await extractResponsesText(data, arg);
    const reason = incompleteReason(data) || "Incomplete response";
    return { type: "fail", result: result ? `${reason}\n${result}` : reason };
  }

  const calls = extractResponsesFunctionCalls(data);
  if (calls.length > 0) {
    return await handleResponsesFunctionCalls(
      data,
      calls,
      options,
      requestRetrys,
    );
  }

  const result = await extractResponsesText(data, arg);
  if (!result) {
    return {
      type: "fail",
      result: incompleteReason(data) || rawText,
    };
  }
  return { type: "success", result };
}

async function interpretResponsesHttpData(
  parsed: ReturnType<typeof parseResponsesData>,
  rawText: string,
  options: ResponsesHttpOptions,
  requestRetrys: number,
): Promise<requestDataResponse> {
  if (!parsed.valid) {
    return { type: "fail", result: rawText };
  }
  return await formatParsedResponsesData(
    parsed.parsed,
    rawText,
    options,
    requestRetrys,
  );
}

async function requestHTTPResponsesAPI(
  options: ResponsesHttpOptions,
): Promise<requestDataResponse> {
  const { requestURL, body, headers, arg, networkOptions } = options;
  const sql = await getSqlStorage();
  const requestRetrys = (await sql.setting.get("requestRetrys")) ?? 2;
  const externalBody = toExternalResponsesBody(body);
  const nodeTransport = resolveResponsesNodeTransport(
    requestURL,
    arg.modelInfo.format,
  );
  const remoteTransport = nodeTransport
    ? await tryExecuteNodeProviderTransport(
        nodeTransport.format,
        { body: externalBody, headers, ...nodeTransport.payload },
        arg.abortSignal,
      )
    : null;
  const response =
    remoteTransport ??
    (await globalFetch(requestURL, {
      body: externalBody,
      headers,
      chatId: arg.chatId,
      abortSignal: arg.abortSignal,
      interceptor: "openai_response_api",
      networkRoute: networkOptions.networkRoute,
      requestTimeoutMs: networkOptions.requestTimeoutMs,
    }));

  if (!response.ok) {
    return {
      type: "fail",
      result: m.errors_httpError() + `${JSON.stringify(response.data)}`,
    };
  }
  return await interpretResponsesHttpData(
    parseResponsesData(response.data),
    stringifyBoundaryResponse(response.data),
    options,
    requestRetrys,
  );
}

type ResponsesStreamingOptions = {
  requestURL: string;
  body: ResponsesRequestBody;
  headers: Record<string, string>;
  arg: RequestDataArgumentExtended;
  networkOptions: LocalNetworkRequestOptions;
};

async function requestResponsesStreaming(
  options: ResponsesStreamingOptions,
): Promise<requestDataResponse> {
  const { requestURL, body, headers, arg, networkOptions } = options;
  body.stream = true;
  const externalBody = toExternalResponsesBody(body);
  const response = await fetchNative(requestURL, {
    body: JSON.stringify(externalBody),
    method: "POST",
    headers,
    signal: arg.abortSignal,
    chatId: arg.chatId,
    interceptor: "openai_response_api_streaming",
    networkRoute: networkOptions.networkRoute,
    requestTimeoutMs: networkOptions.requestTimeoutMs,
  });

  if (response.status !== 200) {
    return {
      type: "fail",
      result: await textifyReadableStream(response.body),
    };
  }
  if (!response.headers.get("Content-Type")?.includes("text/event-stream")) {
    return {
      type: "fail",
      result: await textifyReadableStream(response.body),
    };
  }
  addFetchLog({
    body: externalBody,
    response: "Streaming",
    success: true,
    url: requestURL,
    status: response.status,
  });
  if (!response.body) {
    return { type: "fail", result: "Empty response body" };
  }

  const transtream = getResponsesTranStream(arg);
  void response.body.pipeTo(transtream.writable);
  return {
    type: "streaming",
    result: wrapResponsesToolStream({
      stream: transtream.readable,
      body,
      headers,
      requestURL,
      arg,
      networkOptions,
    }),
  };
}

export async function requestOpenAIResponseAPI(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const aiModel = arg.aiModel;
  let body = await buildResponsesBody(arg);
  const { requestURL, risuIdentify } = await getResponsesRequestURL(arg);
  const headers = await buildResponsesHeaders(arg, risuIdentify);

  if (aiModel === "reverse_proxy" || aiModel.startsWith("xcustom:::")) {
    body = applyAdditionalParameters(
      body,
      headers,
      await getAdditionalParameters(aiModel),
    );
  }
  if (!arg.useStreaming) body.stream = false;

  const [localNetworkOptions, streamingLocalNetworkOptions] =
    await Promise.all([
      getLocalNetworkRequestOptions(requestURL, undefined, false),
      getLocalNetworkRequestOptions(requestURL, undefined, true),
    ]);

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: requestURL,
        body: toExternalResponsesBody(body),
        headers,
      }),
    };
  }
  if (arg.useStreaming) {
    return await requestResponsesStreaming({
      requestURL,
      body,
      headers,
      arg,
      networkOptions: streamingLocalNetworkOptions,
    });
  }
  return await requestHTTPResponsesAPI({
    requestURL,
    body,
    headers,
    arg,
    networkOptions: localNetworkOptions,
  });
}
