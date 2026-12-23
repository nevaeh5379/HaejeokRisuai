import { z } from "zod";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { Ollama, type ChatRequest } from "ollama/dist/browser.mjs";
import { fetchNative } from "../../core/globalApi.svelte";
import { LLMFormat } from "../../model/modellist";

import {
  DEFAULT_OLLAMA_CLOUD_CHAT_URL,
  resolveOllamaCloudTransportUrl,
} from "@risuai/chat-core/ollamaProvider.ts";
import type { JsonObject } from "@risuai/protocol/json.ts";
import { unstringlizeChat } from "../chat/stringlize";
import { requestClaude } from "./anthropic";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
  StreamResponseChunk,
} from "./requestContracts";
import { resolveOllamaRequestModel } from "./ollamaModel";
import { shouldUseNodeOllamaCloudTransport } from "./ollamaTransport";
import { getProviderModeOverride } from "./providerRoleSettings";
import { tryExecuteNodeProviderTransport } from "./nodeProviderExecutor";
import { requestOpenAI, requestOpenAIResponseAPI } from "./openAI/requests";
import { applyAdditionalParameters, getAdditionalParameters } from "./shared";
import { readPresetFields } from "./openAI/shared";

type OllamaThinkMode = boolean | "low" | "medium" | "high";

const ollamaMessageSchema = z.object({
  role: z.string().optional(),
  content: z.string().optional(),
  thinking: z.string().optional(),
});

const ollamaResponseSchema = z.object({
  message: ollamaMessageSchema.optional(),
});

const jsonObjectSchema = z.object({}).catchall(z.json());

const fetchMethodSchema = z.enum(["POST", "GET", "PUT", "DELETE", "PATCH"]);

const OLLAMA_SETTING_KEYS = [
  "ollamaRequestFormat",
  "ollamaThinkingMode",
  "ollamaApiKey",
  "ollamaURL",
  "ollamaModel",
  "ollamaSubModel",
  "ollamaCloudModel",
  "ollamaCloudSubModel",
] as const;

function getOllamaThinkMode(mode: string): OllamaThinkMode | undefined {
  switch (mode) {
    case "off":
      return false;
    case "on":
      return true;
    case "low":
    case "medium":
    case "high":
      return mode;
    default:
      return undefined;
  }
}

function formatThinkingOutput(thinking: string, content: string): string {
  return thinking
    ? `<Thoughts>\n${thinking}\n</Thoughts>\n\n${content}`
    : content;
}

function normalizeFetchHeaders(headers?: HeadersInit): {
  [key: string]: string;
} {
  if (!headers) return {};
  if (headers instanceof Headers) return Object.fromEntries(headers.entries());
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return headers;
}

function normalizeFetchBody(
  body: BodyInit | ArrayBuffer | null | undefined,
): string | Uint8Array | ArrayBuffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return body;
  throw new Error("Unsupported Ollama fetch body");
}

async function ollamaCloudFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const url = input instanceof Request ? input.url : input.toString();
  const method = fetchMethodSchema.parse(
    init.method ?? (input instanceof Request ? input.method : "GET"),
  );
  const headers = normalizeFetchHeaders(
    init.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const body = normalizeFetchBody(
    init.body ??
      (input instanceof Request ? await input.arrayBuffer() : undefined),
  );

  const response = await fetchNative(url, {
    body,
    headers,
    method,
    signal: init.signal ?? undefined,
    interceptor: "ollama_sdk",
  });

  return normalizeOllamaStreamResponse(response);
}

type OllamaStreamNormalizerState = {
  depth: number;
  inString: boolean;
  escaped: boolean;
};

function advanceOllamaStreamState(
  state: OllamaStreamNormalizerState,
  char: string,
): { boundary: boolean } {
  if (state.escaped) {
    state.escaped = false;
    return { boundary: false };
  }
  if (char === "\\" && state.inString) {
    state.escaped = true;
    return { boundary: false };
  }
  if (char === '"') {
    state.inString = !state.inString;
    return { boundary: false };
  }
  if (state.inString) return { boundary: false };
  if (char === "{") {
    state.depth++;
    return { boundary: false };
  }
  if (char === "}") {
    state.depth = Math.max(0, state.depth - 1);
    return { boundary: state.depth === 0 };
  }
  return { boundary: false };
}

export function normalizeOllamaStreamResponse(response: Response): Response {
  if (!response.body) return response;

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const state: OllamaStreamNormalizerState = {
    depth: 0,
    inString: false,
    escaped: false,
  };

  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        let out = "";
        let lastFlush = 0;
        const text = decoder.decode(chunk, { stream: true });

        for (let index = 0; index < text.length; index++) {
          const char = text[index];
          const step = advanceOllamaStreamState(state, char);
          if (step.boundary) {
            out += text.slice(lastFlush, index + 1) + "\n";
            lastFlush = index + 1;
          }
        }

        if (lastFlush < text.length) out += text.slice(lastFlush);
        if (out) controller.enqueue(encoder.encode(out));
      },
    }),
  );

  return new Response(stream, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
}

async function readOllamaConfig() {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([...OLLAMA_SETTING_KEYS]),
    readPresetFields(["seperateModelsForAxModels", "providerModelOverrides"]),
  ]);
  return {
    requestFormat: settings.ollamaRequestFormat ?? LLMFormat.Ollama,
    thinkingMode: settings.ollamaThinkingMode ?? "auto",
    apiKey: settings.ollamaApiKey ?? "",
    url: settings.ollamaURL ?? "",
    seperateModelsForAxModels: preset?.seperateModelsForAxModels ?? false,
    providerModelOverrides: preset?.providerModelOverrides,
    modelSettings: {
      ollamaModel: settings.ollamaModel ?? "",
      ollamaSubModel: settings.ollamaSubModel,
      ollamaCloudModel: settings.ollamaCloudModel ?? "",
      ollamaCloudSubModel: settings.ollamaCloudSubModel,
    },
  };
}

type OllamaConfig = Awaited<ReturnType<typeof readOllamaConfig>>;

function resolveOllamaTarget(
  arg: RequestDataArgumentExtended,
  config: OllamaConfig,
) {
  const isCloud = arg.aiModel === "ollama-cloud";
  const requestFormat = isCloud ? config.requestFormat : LLMFormat.Ollama;
  const modeOverride = getProviderModeOverride(
    config.seperateModelsForAxModels,
    config.providerModelOverrides,
    arg.mode,
  );
  const ollamaModel = resolveOllamaRequestModel(
    config.modelSettings,
    isCloud ? "cloud" : "local",
    arg.mode,
    modeOverride,
  );
  return {
    isCloud,
    requestFormat,
    ollamaModel,
    ollamaThinkMode: getOllamaThinkMode(config.thinkingMode),
    apiKey: config.apiKey,
    url: config.url,
  };
}

type OllamaTarget = ReturnType<typeof resolveOllamaTarget>;

function requireOllamaCloudUrl(
  api: "openai-chat" | "responses" | "anthropic",
): string {
  const url = resolveOllamaCloudTransportUrl(api);
  if (!url) throw new Error("Unsupported Ollama cloud transport");
  return url;
}

async function tryOllamaCloudRedirect(
  arg: RequestDataArgumentExtended,
  target: OllamaTarget,
): Promise<requestDataResponse | null> {
  if (!target.isCloud) return null;
  if (target.requestFormat === LLMFormat.OpenAICompatible) {
    arg.customURL = requireOllamaCloudUrl("openai-chat");
    arg.key = target.apiKey;
    arg.modelInfo.internalID = target.ollamaModel;
    return await requestOpenAI(arg);
  }
  if (target.requestFormat === LLMFormat.OpenAIResponseAPI) {
    arg.customURL = requireOllamaCloudUrl("responses");
    arg.key = target.apiKey;
    arg.modelInfo.internalID = target.ollamaModel;
    return await requestOpenAIResponseAPI(arg);
  }
  if (target.requestFormat === LLMFormat.Anthropic) {
    arg.customURL = requireOllamaCloudUrl("anthropic");
    arg.key = target.apiKey;
    arg.modelInfo = {
      ...arg.modelInfo,
      internalID: target.ollamaModel,
      parameters: ["temperature", "top_k", "top_p"],
    };
    return await requestClaude(arg);
  }
  return null;
}

function buildOllamaMessages(
  formated: RequestDataArgumentExtended["formated"],
): NonNullable<ChatRequest["messages"]> {
  const messages: NonNullable<ChatRequest["messages"]> = [];
  for (const message of formated) {
    if (
      message.role === "assistant" ||
      message.role === "user" ||
      message.role === "system"
    ) {
      messages.push({ role: message.role, content: message.content });
    }
  }
  return messages;
}

async function prepareOllamaRequest(
  arg: RequestDataArgumentExtended,
  target: OllamaTarget,
) {
  const customHeaders: Record<string, string> =
    target.isCloud && target.apiKey
      ? { Authorization: "Bearer " + target.apiKey }
      : {};
  const initialBody: ChatRequest = {
    model: target.ollamaModel,
    messages: buildOllamaMessages(arg.formated),
    stream: arg.useStreaming,
    think: target.ollamaThinkMode,
  };
  const requestBody = applyAdditionalParameters(
    initialBody,
    customHeaders,
    await getAdditionalParameters(arg.aiModel),
  );
  return { requestBody, customHeaders };
}

function toWireJsonObject(value: object): JsonObject {
  const serialized: unknown = JSON.parse(JSON.stringify(value));
  return jsonObjectSchema.parse(serialized);
}

type OllamaExecutionContext = {
  arg: RequestDataArgumentExtended;
  target: OllamaTarget;
  requestBody: ChatRequest;
  customHeaders: Record<string, string>;
  ollama: Ollama;
};

async function tryOllamaNodeTransport(
  context: OllamaExecutionContext,
  nonStreamingRequest: ChatRequest & { stream: false },
) {
  const { arg, target, customHeaders } = context;
  if (
    !shouldUseNodeOllamaCloudTransport({
      isCloud: target.isCloud,
      requestFormat: target.requestFormat,
      useStreaming: arg.useStreaming,
    })
  ) {
    return null;
  }
  return await tryExecuteNodeProviderTransport(
    LLMFormat.Ollama,
    {
      api: "native",
      body: toWireJsonObject(nonStreamingRequest),
      headers: {
        "Content-Type": "application/json",
        ...customHeaders,
      },
    },
    arg.abortSignal,
  );
}

function parseOllamaResponseText(rawResponse: unknown): {
  thinking: string;
  content: string;
} {
  const parsed = ollamaResponseSchema.safeParse(rawResponse);
  const message = parsed.success ? parsed.data.message : undefined;
  return {
    thinking: message?.thinking ?? "",
    content: message?.content ?? "",
  };
}

async function handleOllamaNonStreaming(
  context: OllamaExecutionContext,
): Promise<requestDataResponse> {
  const { arg, requestBody, ollama } = context;
  const nonStreamingRequest: ChatRequest & { stream: false } = {
    ...requestBody,
    stream: false,
  };
  const remoteTransport = await tryOllamaNodeTransport(
    context,
    nonStreamingRequest,
  );
  if (remoteTransport && !remoteTransport.ok) {
    return {
      type: "fail",
      result:
        typeof remoteTransport.data === "string"
          ? remoteTransport.data
          : JSON.stringify(remoteTransport.data),
      model: arg.aiModel,
    };
  }

  const rawResponse: unknown =
    remoteTransport?.data ?? (await ollama.chat(nonStreamingRequest));
  const { thinking, content } = parseOllamaResponseText(rawResponse);
  return {
    type: "success",
    result: await unstringlizeChat(
      formatThinkingOutput(thinking, content),
      arg.formated,
      arg.currentChar?.name ?? "",
      arg.triggerTarget,
    ),
    model: arg.aiModel,
  };
}

async function handleOllamaStreaming(
  context: OllamaExecutionContext,
): Promise<requestDataResponse> {
  const { arg, requestBody, ollama } = context;
  const streamingRequest: ChatRequest & { stream: true } = {
    ...requestBody,
    stream: true,
  };
  const response = await ollama.chat(streamingRequest);

  const readableStream = new ReadableStream<StreamResponseChunk>({
    async start(controller) {
      let content = "";
      let thinking = "";
      for await (const chunk of response) {
        const parsed = ollamaResponseSchema.safeParse(chunk);
        const message = parsed.success ? parsed.data.message : undefined;
        thinking += message?.thinking ?? "";
        content += message?.content ?? "";
        controller.enqueue({
          "0": formatThinkingOutput(thinking, content),
        });
      }
      controller.close();
    },
  });

  return {
    type: "streaming",
    result: readableStream,
    model: arg.aiModel,
  };
}

export async function requestOllama(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readOllamaConfig();
  const target = resolveOllamaTarget(arg, config);
  const cloudRedirect = await tryOllamaCloudRedirect(arg, target);
  if (cloudRedirect) return cloudRedirect;

  const { requestBody, customHeaders } = await prepareOllamaRequest(
    arg,
    target,
  );

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: target.isCloud
          ? DEFAULT_OLLAMA_CLOUD_CHAT_URL
          : `${target.url}/api/chat`,
        model: target.ollamaModel,
        source: target.isCloud ? "cloud" : "local",
        stream: arg.useStreaming,
        think: target.ollamaThinkMode,
        headers:
          Object.keys(customHeaders).length > 0 ? customHeaders : undefined,
        body: requestBody,
      }),
    };
  }

  const ollama = new Ollama({
    host: target.isCloud ? "https://ollama.com" : target.url,
    headers:
      Object.keys(customHeaders).length > 0 ? customHeaders : undefined,
    fetch: target.isCloud ? ollamaCloudFetch : undefined,
  });

  const context: OllamaExecutionContext = {
    arg,
    target,
    requestBody,
    customHeaders,
    ollama,
  };
  if (!arg.useStreaming) return await handleOllamaNonStreaming(context);
  return await handleOllamaStreaming(context);
}
