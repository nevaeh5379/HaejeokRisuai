import type { z } from "zod";
import { readJsonResponseWithSchema } from "@risuai/protocol/boundaries/json.ts";
import {
  parseOptionalResponse,
  requestJsonValueSchema,
  stringifyBoundaryResponse,
} from "../../boundaries/request";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { formatGoogleTextResponse } from "@risuai/chat-core/googleProvider.ts";
import {
  fetchNative,
  textifyReadableStream,
} from "src/ts/core/globalApi.svelte";
import { LLMFormat } from "src/ts/model/modellist";
import { v4 } from "uuid";
import { alertError } from "src/ts/gui/alert";
import {
  saveInlayedSignature,
  setInlayAsset,
  writeInlayImage,
} from "../../files/inlays";
import { extractJSON } from "../../templates/jsonSchema";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import { resolveRequestParserContext } from "../requestContext";
import { tryExecuteNodeProviderTransport } from "../nodeProviderExecutor";
import { bodyIntercepterStore } from "src/ts/core/stores.svelte";
import { readPresetFields } from "../openAI/shared";
import {
  googleResponsePayloadSchema,
  type GoogleFunctionCallPayload,
  type GoogleResponse,
  type GoogleResponsePart,
} from "./schemas";
import { executeGoogleToolCalls } from "./conversation";
import {
  getGoogleTranStream,
  wrapGoogleToolStream,
} from "./stream";
import type {
  GooglePartPayload,
  GoogleRequestBody,
} from "./types";

type GoogleRequestConfig = {
  simplifiedToolUse: boolean;
  requestRetrys: number;
  streamGeminiThoughts: boolean;
  googleAccessToken: string;
  jsonSchemaEnabled: boolean;
};

type GoogleResponseTextPart = { text: string; thought?: boolean };

async function readGoogleRequestConfig(): Promise<GoogleRequestConfig> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
      "simplifiedToolUse",
      "requestRetrys",
      "streamGeminiThoughts",
      "google",
    ]),
    readPresetFields(["jsonSchemaEnabled"], sql),
  ]);
  return {
    simplifiedToolUse: settings.simplifiedToolUse ?? false,
    requestRetrys: settings.requestRetrys ?? 2,
    streamGeminiThoughts: settings.streamGeminiThoughts ?? false,
    googleAccessToken: settings.google?.accessToken ?? "",
    jsonSchemaEnabled: preset?.jsonSchemaEnabled ?? false,
  };
}

function fallBackGemini(originalError: string): requestDataResponse {
  return {
    type: "fail",
    result: originalError,
    failByServerError: true,
  };
}

async function processTextResponse(
  rDatas: GoogleResponseTextPart[],
  arg: RequestDataArgumentExtended,
  jsonSchemaEnabled: boolean,
): Promise<string> {
  const extractJsonKey = arg.extractJson;
  const shouldExtractJson =
    Boolean(extractJsonKey) && (jsonSchemaEnabled || Boolean(arg.schema));
  const parserContext =
    shouldExtractJson && extractJsonKey
      ? await resolveRequestParserContext(arg)
      : undefined;
  return formatGoogleTextResponse(rDatas, {
    transformText:
      shouldExtractJson && extractJsonKey
        ? (text) => extractJSON(text, extractJsonKey, parserContext)
        : undefined,
  });
}

async function processInlineData(
  inlineData: { mimeType: string; data: string },
  rDatas: GoogleResponseTextPart[],
): Promise<void> {
  if (inlineData.mimeType.startsWith("image/")) {
    const imgHTML = new Image();
    const id = crypto.randomUUID();
    imgHTML.src = `data:${inlineData.mimeType};base64,${inlineData.data}`;
    await writeInlayImage(imgHTML, { id });
    rDatas.push({ text: `{{inlayeddata::${id}}}` });
    return;
  }
  const id = v4();
  await setInlayAsset(id, {
    name: "gemini-audio",
    type: "audio",
    data: `data:${inlineData.mimeType};base64,${inlineData.data}`,
    height: 0,
    width: 0,
    ext: inlineData.mimeType.split("/")[1],
  });
}

async function processSignaturePart(
  part: GoogleResponsePart,
  rDatas: GoogleResponseTextPart[],
  arg: RequestDataArgumentExtended,
): Promise<void> {
  if (!part.thoughtSignature || !arg.saveSignatures) return;
  const sigId = v4();
  await saveInlayedSignature(sigId, {
    source: arg.modelInfo.internalID || arg.modelInfo.id,
    sourceFormat: arg.modelInfo.format,
    signatures: [{ type: "text", content: part.text ?? "" }],
  });
  rDatas[rDatas.length - 1].text =
    `{{inlayeddata::${sigId}}}\n\n` + rDatas[rDatas.length - 1].text;
}

async function processGooglePart(
  part: GoogleResponsePart,
  rDatas: GoogleResponseTextPart[],
  arg: RequestDataArgumentExtended,
): Promise<void> {
  if (part.text) {
    rDatas.push({ text: part.text, thought: part.thought });
  }
  await processSignaturePart(part, rDatas, arg);
  if (part.inlineData) await processInlineData(part.inlineData, rDatas);
}

async function notifyGoogleUsageMetadata(data: GoogleResponse): Promise<void> {
  if (!data.usageMetadata) return;
  for (const interceptor of bodyIntercepterStore) {
    try {
      await interceptor.callback(
        {
          usageMetadata: data.usageMetadata,
          modelStatus: data.modelStatus,
          promptFeedback: data.promptFeedback,
        },
        "meta_gemini",
      );
    } catch (error) {
      console.error(error);
    }
  }
}

async function processGoogleResponseItem(
  data: GoogleResponse,
  rDatas: GoogleResponseTextPart[],
  arg: RequestDataArgumentExtended,
): Promise<GoogleResponsePart[]> {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    await processGooglePart(part, rDatas, arg);
  }
  await notifyGoogleUsageMetadata(data);
  return parts;
}

function parseGoogleResponseItems(
  parsed: z.infer<typeof googleResponsePayloadSchema> | null,
): GoogleResponse[] {
  if (!parsed) return [];
  return Array.isArray(parsed) ? parsed : [parsed];
}

async function processGoogleResponseItems(
  responses: GoogleResponse[],
  rDatas: GoogleResponseTextPart[],
  arg: RequestDataArgumentExtended,
): Promise<GoogleResponsePart[]> {
  const parts: GoogleResponsePart[] = [];
  for (const data of responses) {
    const itemParts = await processGoogleResponseItem(data, rDatas, arg);
    parts.push(...itemParts);
  }
  return parts.filter((part) => Boolean(part));
}

async function handleGoogleStreamingRequest(
  url: string,
  body: GoogleRequestBody,
  headers: Record<string, string>,
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({ url, body, headers }),
    };
  }
  const f = await fetchNative(url, {
    headers,
    body: JSON.stringify(body),
    method: "POST",
    chatId: arg.chatId,
    signal: arg.abortSignal,
    interceptor: "gemini_base_stream",
  });
  if (f.status !== 200) {
    const text = await textifyReadableStream(f.body);
    if (text.includes("RESOURCE_EXHAUSTED")) return fallBackGemini(text);
    return { type: "fail", result: text };
  }
  const transtream = getGoogleTranStream({
    modelInfo: arg.modelInfo,
    saveSignature: arg.saveSignatures ?? false,
  });
  if (!f.body) return { type: "fail", result: "Empty response body" };
  void f.body.pipeTo(transtream.writable);
  return {
    type: "streaming",
    result: wrapGoogleToolStream({
      stream: transtream.readable,
      body,
      headers,
      url,
      arg,
    }),
  };
}

type GoogleRequestContext = {
  url: string;
  body: GoogleRequestBody;
  headers: Record<string, string>;
  arg: RequestDataArgumentExtended;
  config: GoogleRequestConfig;
};

async function retryGoogleRequest(
  context: GoogleRequestContext,
): Promise<requestDataResponse> {
  const { url, body, headers, arg, config } = context;
  let attempt = 1;
  let result = await requestGoogle(url, body, headers, arg);
  while (result.type === "fail" && attempt <= config.requestRetrys) {
    attempt++;
    result = await requestGoogle(url, body, headers, arg);
  }
  return result;
}

function collectFunctionCallPayloads(
  parts: readonly GoogleResponsePart[],
): GoogleFunctionCallPayload[] {
  const calls: GoogleFunctionCallPayload[] = [];
  for (const part of parts) {
    if (part.functionCall) calls.push(part.functionCall);
  }
  return calls;
}

type GoogleToolResponseContext = GoogleRequestContext & {
  rDatas: GoogleResponseTextPart[];
  parts: GooglePartPayload[];
  calls: GoogleFunctionCallPayload[];
};

async function handleGoogleToolResponse(
  context: GoogleToolResponseContext,
): Promise<requestDataResponse> {
  const { body, arg, config, rDatas, parts, calls } = context;
  const chat = body.contents;
  if (config.simplifiedToolUse) {
    chat.push({
      role: "model",
      parts: calls.map((call) => ({
        functionCall: { name: call.name, args: call.args },
      })),
    });
  } else {
    chat.push({
      role: "model",
      parts: parts.filter((part) => !part.thought),
    });
  }
  if (chat.length >= 2 && chat[chat.length - 2].role === "model") {
    chat[chat.length - 2].parts = chat[chat.length - 2].parts.concat(
      chat[chat.length - 1].parts,
    );
    chat.pop();
  }

  const { functionParts, callCodes } = await executeGoogleToolCalls(
    calls,
    arg,
  );
  chat.push({ parts: functionParts });
  body.contents = chat;

  const resRec = await retryGoogleRequest(context);
  const result =
    (config.simplifiedToolUse
      ? ""
      : (await processTextResponse(rDatas, arg, config.jsonSchemaEnabled)) +
        "\n\n") + callCodes.join("\n\n");

  if (resRec.type === "fail") {
    void alertError("Failed to fetch model response after tool execution");
    return { type: "success", result };
  }
  if (resRec.type === "success") {
    return { type: "success", result: result + "\n\n" + resRec.result };
  }
  return resRec;
}

type GoogleFetchResult =
  | {
      ok: true;
      parsed: z.infer<typeof googleResponsePayloadSchema> | null;
      rawText: string;
    }
  | { ok: false; response: requestDataResponse };

type GoogleNodeTransport = Awaited<
  ReturnType<typeof tryExecuteNodeProviderTransport>
>;

async function tryGoogleNodeTransport(
  context: GoogleRequestContext,
): Promise<GoogleNodeTransport | null> {
  const { body, headers, arg, config } = context;
  if (arg.modelInfo.format !== LLMFormat.GoogleCloud || arg.customURL) {
    return null;
  }
  const googleApiKey = arg.key || config.googleAccessToken;
  return await tryExecuteNodeProviderTransport(
    LLMFormat.GoogleCloud,
    {
      body,
      headers,
      modelId: arg.modelInfo.internalID ?? "",
      apiKey: googleApiKey,
    },
    arg.abortSignal,
  );
}

function resultFromFailedNodeTransport(
  remote: NonNullable<GoogleNodeTransport>,
): GoogleFetchResult {
  const data =
    typeof remote.data === "string"
      ? remote.data
      : JSON.stringify(remote.data);
  const text = JSON.stringify(data);
  if (text.includes("RESOURCE_EXHAUSTED")) {
    return { ok: false, response: fallBackGemini(text) };
  }
  return {
    ok: false,
    response: {
      type: "fail",
      result: `${text} (status: ${remote.status})`,
    },
  };
}

async function fetchGoogleHttpData(
  context: GoogleRequestContext,
): Promise<GoogleFetchResult> {
  const { url, body, headers, arg } = context;
  const res = await fetchNative(url, {
    headers,
    body: JSON.stringify(body),
    method: "POST",
    chatId: arg.chatId,
    signal: arg.abortSignal,
    interceptor: "gemini_base",
  });
  if (!res.ok) {
    const data = await res.text();
    const text = JSON.stringify(data);
    if (text.includes("RESOURCE_EXHAUSTED")) {
      return { ok: false, response: fallBackGemini(text) };
    }
    return {
      ok: false,
      response: { type: "fail", result: `${text} (status: ${res.status})` },
    };
  }
  const rawJson = await readJsonResponseWithSchema(res, requestJsonValueSchema);
  return {
    ok: true,
    parsed: parseOptionalResponse(rawJson, googleResponsePayloadSchema),
    rawText: stringifyBoundaryResponse(rawJson),
  };
}

async function fetchGoogleStandardData(
  context: GoogleRequestContext,
): Promise<GoogleFetchResult> {
  const remote = await tryGoogleNodeTransport(context);
  if (!remote) return await fetchGoogleHttpData(context);
  if (!remote.ok) return resultFromFailedNodeTransport(remote);
  return {
    ok: true,
    parsed: parseOptionalResponse(remote.data, googleResponsePayloadSchema),
    rawText: stringifyBoundaryResponse(remote.data),
  };
}

async function handleGoogleStandardRequest(
  context: GoogleRequestContext,
): Promise<requestDataResponse> {
  const { arg, config } = context;
  const fetched = await fetchGoogleStandardData(context);
  if (!fetched.ok) return fetched.response;

  const rDatas: GoogleResponseTextPart[] = [];
  const parsedResponses = parseGoogleResponseItems(fetched.parsed);
  const parts = await processGoogleResponseItems(
    parsedResponses,
    rDatas,
    arg,
  );
  const calls = collectFunctionCallPayloads(parts);
  if (calls.length > 0) {
    return await handleGoogleToolResponse({
      ...context,
      rDatas,
      parts,
      calls,
    });
  }

  const result = await processTextResponse(rDatas, arg, config.jsonSchemaEnabled);
  if (!result) {
    return {
      type: "fail",
      result: `Got empty response: ${fetched.rawText}`,
    };
  }
  console.log(result);
  return { type: "success", result };
}

export async function requestGoogle(
  url: string,
  body: GoogleRequestBody,
  headers: Record<string, string>,
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readGoogleRequestConfig();
  if (
    (arg.modelInfo.format === LLMFormat.GoogleCloud ||
      arg.modelInfo.format === LLMFormat.VertexAIGemini) &&
    arg.useStreaming
  ) {
    return await handleGoogleStreamingRequest(url, body, headers, arg);
  }
  return await handleGoogleStandardRequest({ url, body, headers, arg, config });
}
