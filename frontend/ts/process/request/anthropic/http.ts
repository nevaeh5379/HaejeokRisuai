import { stringifyBoundaryResponse } from "../../boundaries/request";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  fetchNative,
  globalFetch,
  textifyReadableStream,
} from "src/ts/core/globalApi.svelte";
import { LLMFormat } from "src/ts/model/modellist";
import { DEFAULT_ANTHROPIC_MESSAGES_URL } from "@risuai/chat-core/anthropicProvider.ts";
import { sleep } from "src/ts/util/util";

import { extractJSON } from "../../templates/jsonSchema";
import { serializeToolArgs } from "../../mcp/mcpParsing";
import { callTool, encodeToolCall } from "../../mcp/mcp";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
  StreamResponseChunk,
} from "../requestContracts";
import { resolveRequestToolContext } from "../requestContext";
import { resolveRequestParserContext } from "../requestContext";
import { tryExecuteNodeProviderTransport } from "../nodeProviderExecutor";
import { matchesNodeOllamaCloudEndpoint } from "../ollamaTransport";
import { parseAnthropicMessageResponse } from "../../boundaries/providerResponses";
import {
  anthropicStreamEventSchema,
  type AnthropicResponseContent,
  type AnthropicStreamEvent,
} from "./schemas";
import {
  formatAnthropicContentText,
  mapAnthropicToolResponseContent,
  toAnthropicRequestContentBlock,
} from "./format";
import type {
  AnthropicContentBlock,
  AnthropicMessage,
  AnthropicRequestBody,
} from "./types";

type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

type ClaudeHttpConfig = {
  antiServerOverloads: boolean;
  jsonSchemaEnabled: boolean;
  jsonSchema: string;
};

async function readClaudePresetSchemaConfig(sql: SqlStorage): Promise<{
  jsonSchemaEnabled: boolean;
  jsonSchema: string;
}> {
  const activePresetHandle = await sql.preset.active.get();
  const presetTargetId =
    activePresetHandle?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ??
    null;
  if (!presetTargetId) return { jsonSchemaEnabled: false, jsonSchema: "" };
  const preset = await sql.preset.read(
    presetTargetId,
    "jsonSchemaEnabled",
    "jsonSchema",
  );
  return {
    jsonSchemaEnabled: preset.jsonSchemaEnabled,
    jsonSchema: preset.jsonSchema,
  };
}

async function readClaudeHttpConfig(): Promise<ClaudeHttpConfig> {
  const sql = await getSqlStorage();
  const [settings, presetConfig] = await Promise.all([
    sql.setting.getMany(["antiServerOverloads"]),
    readClaudePresetSchemaConfig(sql),
  ]);
  return {
    antiServerOverloads: settings.antiServerOverloads ?? false,
    ...presetConfig,
  };
}

type AnthropicStreamRuntime = {
  text: string;
  thinking: boolean;
  parserData: string;
  index: number;
  prevText: string;
  breakWhile: boolean;
  reader: ReadableStreamDefaultReader<Uint8Array>;
  decoder: TextDecoder;
};

type AnthropicStreamLineContext = {
  controller: ReadableStreamDefaultController<StreamResponseChunk>;
  replacerURL: string;
  body: AnthropicRequestBody;
  headers: Record<string, string>;
  arg: RequestDataArgumentExtended;
  antiServerOverloads: boolean;
  runtime: AnthropicStreamRuntime;
};

function appendAnthropicDeltaText(
  runtime: AnthropicStreamRuntime,
  text: string,
): void {
  if (runtime.thinking) {
    runtime.text += "</Thoughts>\n\n";
    runtime.thinking = false;
  }
  runtime.text += text;
}

function appendAnthropicDeltaThinking(
  runtime: AnthropicStreamRuntime,
  thinking: string,
): void {
  if (!runtime.thinking) {
    runtime.text += "<Thoughts>\n";
    runtime.thinking = true;
  }
  runtime.text += thinking;
}

function appendAnthropicDeltaRedacted(runtime: AnthropicStreamRuntime): void {
  if (!runtime.thinking) {
    runtime.text += "<Thoughts>\n";
    runtime.thinking = true;
  }
  runtime.text += "\n{{redacted_thinking}}\n";
}

function applyAnthropicDelta(
  delta: AnthropicStreamEvent["delta"],
  runtime: AnthropicStreamRuntime,
): void {
  if (!delta) return;
  if (delta.type === "text" || delta.type === "text_delta") {
    appendAnthropicDeltaText(runtime, delta.text ?? "");
    return;
  }
  if (delta.type === "thinking" || delta.type === "thinking_delta") {
    appendAnthropicDeltaThinking(runtime, delta.thinking ?? "");
    return;
  }
  if (delta.type === "redacted_thinking") {
    appendAnthropicDeltaRedacted(runtime);
  }
}

function applyAnthropicErrorEvent(
  parsed: AnthropicStreamEvent,
  runtime: AnthropicStreamRuntime,
  antiServerOverloads: boolean,
  controller: ReadableStreamDefaultController<StreamResponseChunk>,
): "overload" | null {
  const errormsg = parsed.error?.message;
  if (
    errormsg &&
    errormsg.toLocaleLowerCase().includes("overload") &&
    antiServerOverloads
  ) {
    controller.enqueue({ "0": "Overload detected, retrying..." });
    return "overload";
  }
  runtime.text += "Error:" + errormsg;
  return null;
}

function applyAnthropicStreamEvent(
  parsed: AnthropicStreamEvent,
  runtime: AnthropicStreamRuntime,
  antiServerOverloads: boolean,
  controller: ReadableStreamDefaultController<StreamResponseChunk>,
): "overload" | null {
  if (parsed.type === "content_block_delta") {
    applyAnthropicDelta(parsed.delta, runtime);
  }
  if (parsed.type === "error") {
    return applyAnthropicErrorEvent(
      parsed,
      runtime,
      antiServerOverloads,
      controller,
    );
  }
  return null;
}

function parseAnthropicStreamLine(
  lineData: string,
  context: AnthropicStreamLineContext,
): "overload" | null {
  try {
    const parsed = anthropicStreamEventSchema.safeParse(JSON.parse(lineData));
    if (!parsed.success) return null;
    return applyAnthropicStreamEvent(
      parsed.data,
      context.runtime,
      context.antiServerOverloads,
      context.controller,
    );
  } catch (error) {
    void error;
    return null;
  }
}

async function retryAnthropicOverload(
  context: AnthropicStreamLineContext,
): Promise<void> {
  const { runtime, controller, replacerURL, body, headers, arg } = context;
  runtime.parserData = "";
  runtime.prevText = "";
  runtime.text = "";
  void runtime.reader.cancel();
  const res = await fetchNative(replacerURL, {
    body: JSON.stringify(body),
    headers,
    method: "POST",
    chatId: arg.chatId,
    signal: arg.abortSignal,
    interceptor: "anthropic_streaming_retry",
  });
  if (res.status !== 200 || !res.body) {
    controller.enqueue({
      "0": await textifyReadableStream(res.body),
    });
    runtime.breakWhile = true;
    return;
  }
  runtime.reader = res.body.getReader();
}

async function processAnthropicStreamLines(
  context: AnthropicStreamLineContext,
): Promise<void> {
  const { runtime, controller } = context;
  const parts = runtime.parserData.split("\n");
  for (; runtime.index < parts.length - 1; runtime.index++) {
    runtime.prevText = runtime.text;
    const line = parts[runtime.index];
    if (line.startsWith("data: ")) {
      const result = parseAnthropicStreamLine(line.slice(6), context);
      if (result === "overload") {
        await retryAnthropicOverload(context);
        break;
      }
    }
  }
  runtime.index--;
  runtime.text = runtime.prevText;
  controller.enqueue({ "0": runtime.text });
}

function createAnthropicStream(
  responseBody: ReadableStream<Uint8Array>,
  context: Omit<AnthropicStreamLineContext, "runtime" | "controller">,
): ReadableStream<StreamResponseChunk> {
  return new ReadableStream<StreamResponseChunk>({
    async start(controller) {
      const runtime: AnthropicStreamRuntime = {
        text: "",
        thinking: false,
        parserData: "",
        index: 0,
        prevText: "",
        breakWhile: false,
        reader: responseBody.getReader(),
        decoder: new TextDecoder(),
      };
      const lineContext: AnthropicStreamLineContext = {
        ...context,
        controller,
        runtime,
      };
      for (;;) {
        try {
          if (context.arg.abortSignal?.aborted || runtime.breakWhile) break;
          const { done, value } = await runtime.reader.read();
          if (done) break;
          runtime.parserData += runtime.decoder.decode(value);
          await processAnthropicStreamLines(lineContext);
        } catch {
          await sleep(1);
        }
      }
      if (runtime.thinking) {
        runtime.text += "</Thoughts>\n\n";
        controller.enqueue({ "0": runtime.text });
      }
      controller.close();
    },
  });
}

type ClaudeStreamingHttpOptions = {
  replacerURL: string;
  headers: Record<string, string>;
  body: AnthropicRequestBody;
  arg: RequestDataArgumentExtended;
  antiServerOverloads: boolean;
};

async function requestClaudeStreamingHttp(
  options: ClaudeStreamingHttpOptions,
): Promise<requestDataResponse> {
  const { replacerURL, headers, body, arg, antiServerOverloads } = options;
  const res = await fetchNative(replacerURL, {
    body: JSON.stringify(body),
    headers,
    method: "POST",
    chatId: arg.chatId,
    signal: arg.abortSignal,
    interceptor: "anthropic_streaming",
  });
  if (res.status !== 200) {
    return { type: "fail", result: await textifyReadableStream(res.body) };
  }
  if (!res.body) {
    return { type: "fail", result: "Empty response body" };
  }
  const stream = createAnthropicStream(res.body, {
    replacerURL,
    body,
    headers,
    arg,
    antiServerOverloads,
  });
  return { type: "streaming", result: stream };
}

type AnthropicNodeTransport = {
  format: LLMFormat;
  payload: { api?: "anthropic" };
};

function resolveAnthropicNodeTransport(
  replacerURL: string,
  format: LLMFormat,
): AnthropicNodeTransport | null {
  if (
    replacerURL === DEFAULT_ANTHROPIC_MESSAGES_URL &&
    format === LLMFormat.Anthropic
  ) {
    return { format: LLMFormat.Anthropic, payload: {} };
  }
  if (
    matchesNodeOllamaCloudEndpoint({
      requestURL: replacerURL,
      format,
      api: "anthropic",
    })
  ) {
    return { format: LLMFormat.Ollama, payload: { api: "anthropic" } };
  }
  return null;
}

function ensureClaudeAssistantMessage(
  messages: AnthropicMessage[],
): AnthropicMessage {
  const last = messages.at(-1);
  if (last && last.role === "assistant") return last;
  const assistant: AnthropicMessage = { role: "assistant", content: [] };
  messages.push(assistant);
  return assistant;
}

function ensureClaudeContentArray(
  message: AnthropicMessage,
): AnthropicContentBlock[] {
  if (typeof message.content === "string") {
    const content: AnthropicContentBlock[] = [
      { type: "text", text: message.content },
    ];
    message.content = content;
    return content;
  }
  return message.content;
}

async function processClaudeToolUseContent(
  content: AnthropicResponseContent,
  arg: RequestDataArgumentExtended,
  responseContent: AnthropicContentBlock[],
): Promise<void> {
  const toolName = content.name ?? "";
  const tool = arg.tools?.find((candidate) => candidate.name === toolName);
  const serializedInput = serializeToolArgs(content.input);
  const used = await callTool(
    toolName,
    serializedInput,
    tool?.mcpURL,
    resolveRequestToolContext(arg),
  );
  const toolResponse: AnthropicContentBlock = {
    type: "tool_result",
    tool_use_id: content.id ?? "",
    content: used.map(mapAnthropicToolResponseContent),
  };
  responseContent.push(toolResponse);
  if (arg.rememberToolUsage) {
    arg.additionalOutput ??= "";
    arg.additionalOutput += await encodeToolCall({
      call: {
        id: content.id ?? "",
        name: toolName,
        arg: serializedInput ?? "null",
      },
      response: used,
    });
  }
}

async function appendClaudeToolUseMessages(
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
  contents: AnthropicResponseContent[],
): Promise<void> {
  const messages = body.messages;
  const responseContent: AnthropicContentBlock[] = [];
  for (const content of contents) {
    const lastMessage = ensureClaudeAssistantMessage(messages);
    const lastContent = ensureClaudeContentArray(lastMessage);
    if (content.type === "tool_use") {
      await processClaudeToolUseContent(content, arg, responseContent);
    }
    lastContent.push(toAnthropicRequestContentBlock(content));
  }
  messages.push({ role: "user", content: responseContent });
}

async function fetchClaudeStandardResponse(
  replacerURL: string,
  headers: Record<string, string>,
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
) {
  const nodeTransport = resolveAnthropicNodeTransport(
    replacerURL,
    arg.modelInfo.format,
  );
  const remoteTransport = nodeTransport
    ? await tryExecuteNodeProviderTransport(
        nodeTransport.format,
        { body, headers, ...nodeTransport.payload },
        arg.abortSignal,
      )
    : null;
  return (
    remoteTransport ??
    (await globalFetch(replacerURL, {
      body,
      headers,
      method: "POST",
      chatId: arg.chatId,
      interceptor: "anthropic_http",
    }))
  );
}

function createClaudeHttpFailure(stringlified: string): requestDataResponse {
  return {
    type: "fail",
    result: stringlified,
    failByServerError: stringlified.toLocaleLowerCase().includes("overload"),
  };
}

async function formatClaudeHttpText(
  contents: Parameters<typeof formatAnthropicContentText>[0],
  arg: RequestDataArgumentExtended,
  config: ClaudeHttpConfig,
): Promise<requestDataResponse> {
  const resText = formatAnthropicContentText(contents);
  arg.additionalOutput ??= "";
  if (arg.extractJson && config.jsonSchemaEnabled) {
    return {
      type: "success",
      result:
        arg.additionalOutput +
        extractJSON(
          resText,
          config.jsonSchema,
          await resolveRequestParserContext(arg),
        ),
    };
  }
  return { type: "success", result: arg.additionalOutput + resText };
}

type ClaudeStandardRequestOptions = {
  replacerURL: string;
  headers: Record<string, string>;
  body: AnthropicRequestBody;
  arg: RequestDataArgumentExtended;
  config: ClaudeHttpConfig;
};

async function handleClaudeStandardResponse(
  options: ClaudeStandardRequestOptions & {
    res: Awaited<ReturnType<typeof fetchClaudeStandardResponse>>;
  },
): Promise<requestDataResponse> {
  const { replacerURL, headers, body, arg, config, res } = options;
  if (!res.ok) {
    return createClaudeHttpFailure(stringifyBoundaryResponse(res.data));
  }
  const response = parseAnthropicMessageResponse(res.data);
  if (!response) {
    return { type: "fail", result: stringifyBoundaryResponse(res.data) };
  }
  if (response.error) {
    return createClaudeHttpFailure(JSON.stringify(response.error));
  }
  const contents = response.content;
  if (!contents || contents.length === 0) {
    return { type: "fail", result: stringifyBoundaryResponse(res.data) };
  }

  const hasToolUse = contents.some((content) => content.type === "tool_use");
  if (hasToolUse) {
    await appendClaudeToolUseMessages(body, arg, contents);
    body.stream = false;
    return await requestClaudeHTTP(replacerURL, headers, body, arg);
  }
  return await formatClaudeHttpText(contents, arg, config);
}

async function requestClaudeStandardHttp(
  options: ClaudeStandardRequestOptions,
): Promise<requestDataResponse> {
  const { replacerURL, headers, body, arg } = options;
  const res = await fetchClaudeStandardResponse(
    replacerURL,
    headers,
    body,
    arg,
  );
  return await handleClaudeStandardResponse({ ...options, res });
}

/**
 * Sends an Anthropic Messages HTTP request and handles streaming, tool use, and retries.
 * Anthropic Messages HTTP 요청을 전송하고 스트리밍, 도구 사용, 재시도를 처리함.
 */
export async function requestClaudeHTTP(
  replacerURL: string,
  headers: Record<string, string>,
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readClaudeHttpConfig();
  if (arg.useStreaming) {
    return await requestClaudeStreamingHttp({
      replacerURL,
      headers,
      body,
      arg,
      antiServerOverloads: config.antiServerOverloads,
    });
  }
  return await requestClaudeStandardHttp({
    replacerURL,
    headers,
    body,
    arg,
    config,
  });
}
