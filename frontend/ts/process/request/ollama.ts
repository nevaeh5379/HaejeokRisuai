import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { Ollama } from "ollama/dist/browser.mjs";
import { fetchNative } from "../../core/globalApi.svelte";
import { LLMFormat } from "../../model/modellist";

import {
  DEFAULT_OLLAMA_CLOUD_CHAT_URL,
  resolveOllamaCloudTransportUrl,
} from "@risuai/chat-core/ollamaProvider.ts";
import { unstringlizeChat } from "../chat/stringlize";
import { requestClaude } from "./anthropic";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";
import type { StreamResponseChunk } from "./requestContracts";
import { resolveOllamaRequestModel } from "./ollamaModel";
import { shouldUseNodeOllamaCloudTransport } from "./ollamaTransport";
import { getProviderModeOverride } from "./providerRoleSettings";
import { tryExecuteNodeProviderTransport } from "./nodeProviderExecutor";
import { requestOpenAI, requestOpenAIResponseAPI } from "./openAI/requests";
import { applyAdditionalParameters, getAdditionalParameters } from "./shared";

type OllamaThinkMode = boolean | "low" | "medium" | "high";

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

  return headers as { [key: string]: string };
}

async function ollamaCloudFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const url = input instanceof Request ? input.url : input.toString();
  const method = (init.method ??
    (input instanceof Request ? input.method : "GET")) as
    "POST" | "GET" | "PUT" | "DELETE";
  const headers = normalizeFetchHeaders(
    init.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const body =
    init.body ??
    (input instanceof Request ? await input.arrayBuffer() : undefined);

  const response = await fetchNative(url, {
    body: body as string | Uint8Array | ArrayBuffer | undefined,
    headers,
    method,
    signal: init.signal as AbortSignal,
    interceptor: "ollama_sdk",
  });

  return normalizeOllamaStreamResponse(response);
}

export function normalizeOllamaStreamResponse(response: Response): Response {
  if (!response.body) return response;

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let depth = 0;
  let inString = false;
  let escaped = false;

  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        let out = "";
        let lastFlush = 0;
        const text = decoder.decode(chunk, { stream: true });
        const len = text.length;

        for (let i = 0; i < len; i++) {
          const char = text[i];

          if (escaped) {
            escaped = false;
            continue;
          }
          if (char === "\\" && inString) {
            escaped = true;
            continue;
          }
          if (char === '"') {
            inString = !inString;
            continue;
          }
          if (inString) continue;

          if (char === "{") {
            depth++;
            continue;
          }
          if (char === "}") {
            depth = Math.max(0, depth - 1);
            if (depth === 0) {
              out += text.slice(lastFlush, i + 1) + "\n";
              lastFlush = i + 1;
            }
          }
        }

        if (lastFlush < len) out += text.slice(lastFlush);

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

export async function requestOllama(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
      "ollamaRequestFormat",
      "ollamaThinkingMode",
      "ollamaApiKey",
      "ollamaURL",
      "ollamaModel",
      "ollamaSubModel",
      "ollamaCloudModel",
      "ollamaCloudSubModel",
    ]),
    (async () => {
      const active = await sql.preset.active.get();
      if (active) {
        return await active.get(
          "seperateModelsForAxModels",
          "providerModelOverrides",
        );
      }
      const first = await sql.preset.list({ offset: 0, limit: 1 });
      if (first.length === 0) return null;
      return await sql.preset.read(
        first[0].id,
        "seperateModelsForAxModels",
        "providerModelOverrides",
      );
    })(),
  ]);
  const ollamaRequestFormat = settings.ollamaRequestFormat ?? LLMFormat.Ollama;
  const ollamaThinkingMode = settings.ollamaThinkingMode ?? "auto";
  const ollamaApiKey = settings.ollamaApiKey ?? "";
  const ollamaURL = settings.ollamaURL ?? "";
  const seperateModelsForAxModels = preset?.seperateModelsForAxModels ?? false;
  const providerModelOverrides = preset?.providerModelOverrides;
  const ollamaModelSettings = {
    ollamaModel: settings.ollamaModel ?? "",
    ollamaSubModel: settings.ollamaSubModel,
    ollamaCloudModel: settings.ollamaCloudModel ?? "",
    ollamaCloudSubModel: settings.ollamaCloudSubModel,
  };
  const isCloud = arg.aiModel === "ollama-cloud";
  const requestFormat = isCloud ? ollamaRequestFormat : LLMFormat.Ollama;
  const modeOverride = getProviderModeOverride(
    seperateModelsForAxModels,
    providerModelOverrides,
    arg.mode,
  );
  const ollamaModel = resolveOllamaRequestModel(
    ollamaModelSettings,
    isCloud ? "cloud" : "local",
    arg.mode,
    modeOverride,
  );
  const ollamaThinkMode = getOllamaThinkMode(ollamaThinkingMode);

  if (isCloud && requestFormat === LLMFormat.OpenAICompatible) {
    arg.customURL = resolveOllamaCloudTransportUrl("openai-chat")!;
    arg.key = ollamaApiKey;
    arg.modelInfo.internalID = ollamaModel;
    return requestOpenAI(arg);
  }

  if (isCloud && requestFormat === LLMFormat.OpenAIResponseAPI) {
    arg.customURL = resolveOllamaCloudTransportUrl("responses")!;
    arg.key = ollamaApiKey;
    arg.modelInfo.internalID = ollamaModel;
    return requestOpenAIResponseAPI(arg);
  }

  if (isCloud && requestFormat === LLMFormat.Anthropic) {
    arg.customURL = resolveOllamaCloudTransportUrl("anthropic")!;
    arg.key = ollamaApiKey;
    arg.modelInfo = {
      ...arg.modelInfo,
      internalID: ollamaModel,
      parameters: ["temperature", "top_k", "top_p"],
    };
    return requestClaude(arg);
  }

  const messages: any[] = [];
  for (const v of formated) {
    if (v.role === "assistant" || v.role === "user" || v.role === "system") {
      messages.push({
        role: v.role,
        content: v.content,
      });
    }
  }

  const customHeaders: Record<string, string> =
    isCloud && ollamaApiKey
      ? { Authorization: "Bearer " + ollamaApiKey }
      : {};

  let requestBody: any = {
    model: ollamaModel,
    messages: messages,
    stream: arg.useStreaming,
    think: ollamaThinkMode,
  };

  requestBody = applyAdditionalParameters(
    requestBody,
    customHeaders,
    await getAdditionalParameters(arg.aiModel),
  );

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: isCloud
          ? DEFAULT_OLLAMA_CLOUD_CHAT_URL
          : `${ollamaURL}/api/chat`,
        model: ollamaModel,
        source: isCloud ? "cloud" : "local",
        stream: arg.useStreaming,
        think: ollamaThinkMode,
        headers:
          Object.keys(customHeaders).length > 0 ? customHeaders : undefined,
        body: requestBody,
      }),
    };
  }

  const ollama = new Ollama({
    host: isCloud ? "https://ollama.com" : ollamaURL,
    headers: Object.keys(customHeaders).length > 0 ? customHeaders : undefined,
    fetch: isCloud ? ollamaCloudFetch : undefined,
  });

  if (!arg.useStreaming) {
    requestBody.stream = false;
    const remoteTransport = shouldUseNodeOllamaCloudTransport({
      isCloud,
      requestFormat,
      useStreaming: arg.useStreaming,
    })
      ? await tryExecuteNodeProviderTransport(
          LLMFormat.Ollama,
          {
            api: "native",
            body: requestBody,
            headers: {
              "Content-Type": "application/json",
              ...customHeaders,
            },
          },
          arg.abortSignal,
        )
      : null;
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

    const response: any =
      remoteTransport?.data ?? (await ollama.chat(requestBody));

    const result = formatThinkingOutput(
      response.message?.thinking ?? "",
      response.message?.content ?? "",
    );
    return {
      type: "success",
      result: await unstringlizeChat(
        result,
        formated,
        arg.currentChar?.name ?? "",
        arg.triggerTarget,
      ),
      model: arg.aiModel,
    };
  }

  requestBody.stream = true;
  const response: any = await ollama.chat(requestBody);

  const readableStream = new ReadableStream<StreamResponseChunk>({
    async start(controller) {
      let content = "";
      let thinking = "";
      for await (const chunk of response) {
        thinking += chunk.message?.thinking ?? "";
        content += chunk.message?.content ?? "";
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
