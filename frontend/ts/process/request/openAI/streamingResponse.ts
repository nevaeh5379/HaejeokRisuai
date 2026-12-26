import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  appendOpenAIStreamingFragment,
  mergeOpenAIStreamingToolCallDeltas,
  type OpenAIToolCallLike,
} from "@risuai/chat-core/openAIProvider.ts";
import { alertError } from "src/ts/gui/alert";
import { addFetchLog, fetchNative } from "src/ts/core/globalApi.svelte";
import { LLMFlags } from "src/ts/model/modellist";

import { extractJSON } from "../../templates/jsonSchema";
import type {
  RequestDataArgumentExtended,
  StreamResponseChunk,
} from "../requestContracts";
import { resolveRequestParserContext } from "../requestContext";
import {
  normalizeStoredToolCalls,
  openAIStreamChunkSchema,
  storedToolCallsSchema,
  type OpenAIStreamChoice,
  type OpenAIStreamChunk,
} from "./schemas";
import { runOpenAIChatToolCalls } from "./toolExecution";
import type { OpenAIChatExtra, OpenAIRequestBody, ToolCall } from "./types";
import type { LocalNetworkRequestOptions } from "./shared";

async function readActivePresetValues<K extends keyof PresetFields>(
  keys: readonly [K, ...K[]],
  storage?: ISqlStorage,
): Promise<Pick<PresetFields, K> | null> {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.preset.active.get();
  const targetId =
    active?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ??
    null;
  if (!targetId) return null;
  return sql.preset.read(targetId, ...keys);
}

type ChatStreamState = {
  rawContent: Record<string, string>;
  structuredReasoning: string;
  reasoningFromStructured: boolean;
  toolCallsMap: Record<number, OpenAIToolCallLike>;
  hasToolCalls: boolean;
  finishReason?: string;
};

type StreamResolverState = {
  jsonSchemaEnabledPromise: Promise<boolean> | null;
  parserContextPromise: ReturnType<typeof resolveRequestParserContext> | null;
};

function parseStreamChunk(rawChunk: string): OpenAIStreamChunk | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawChunk);
  } catch {
    return null;
  }
  const result = openAIStreamChunkSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

function applyChoiceText(
  choice: OpenAIStreamChoice,
  arg: RequestDataArgumentExtended,
  state: ChatStreamState,
): void {
  const textFragment = choice.delta?.content ?? choice.text;
  if (!textFragment) return;
  const key = arg.multiGen ? String(choice.index ?? 0) : "0";
  state.rawContent[key] = appendOpenAIStreamingFragment(
    state.rawContent[key] ?? "",
    textFragment,
  );
}

function applyChoiceToolCalls(
  choice: OpenAIStreamChoice,
  state: ChatStreamState,
): void {
  const toolCalls = choice.delta?.tool_calls;
  if (!toolCalls) return;
  state.hasToolCalls = true;
  state.toolCallsMap = mergeOpenAIStreamingToolCallDeltas(
    state.toolCallsMap,
    toolCalls,
  );
}

function applyChoiceReasoning(
  choice: OpenAIStreamChoice,
  state: ChatStreamState,
): void {
  const reasoningChunk =
    choice.delta?.reasoning_content ?? choice.delta?.reasoning;
  if (!reasoningChunk) return;
  state.reasoningFromStructured = true;
  state.structuredReasoning = appendOpenAIStreamingFragment(
    state.structuredReasoning,
    reasoningChunk,
  );
}

function applyStreamChoice(
  choice: OpenAIStreamChoice,
  arg: RequestDataArgumentExtended,
  state: ChatStreamState,
): void {
  applyChoiceText(choice, arg, state);
  applyChoiceToolCalls(choice, state);
  applyChoiceReasoning(choice, state);
  if (typeof choice.finish_reason === "string" && choice.finish_reason) {
    state.finishReason = choice.finish_reason;
  }
}

function applyStreamChunk(
  chunk: OpenAIStreamChunk,
  arg: RequestDataArgumentExtended,
  state: ChatStreamState,
): void {
  for (const choice of chunk.choices ?? []) {
    applyStreamChoice(choice, arg, state);
  }
}

function buildReadedContent(
  state: ChatStreamState,
  arg: RequestDataArgumentExtended,
): { readed: Record<string, string>; currentReasoning: string } {
  let currentReasoning = state.structuredReasoning;
  const readed: Record<string, string> = { ...state.rawContent };
  if (!readed["0"]) readed["0"] = "";

  if (
    arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingOutput) &&
    !state.reasoningFromStructured
  ) {
    const closeIndex = readed["0"].lastIndexOf("</think>");
    if (closeIndex !== -1) {
      currentReasoning = readed["0"].slice(0, closeIndex);
      readed["0"] = readed["0"].slice(closeIndex + "</think>".length);
    }
    if (currentReasoning) {
      currentReasoning = currentReasoning.replace(/<think>/gm, "");
    }
  }

  if (state.hasToolCalls) {
    readed["__tool_calls"] = JSON.stringify(state.toolCallsMap);
  }
  if (state.finishReason) {
    readed["__finish_reason"] = state.finishReason;
  }
  return { readed, currentReasoning };
}

function buildThoughtsChunk(
  content: string,
  currentReasoning: string,
  readed: Record<string, string>,
  hasToolCalls: boolean,
): Record<string, string> {
  const chunkObj: Record<string, string> = {
    "0": `<Thoughts>\n${currentReasoning}\n</Thoughts>\n${content}`,
  };
  if (hasToolCalls) chunkObj["__tool_calls"] = readed["__tool_calls"];
  if (readed["__finish_reason"]) {
    chunkObj["__finish_reason"] = readed["__finish_reason"];
  }
  return chunkObj;
}

async function shouldExtractStructuredJson(
  arg: RequestDataArgumentExtended,
  resolver: StreamResolverState,
): Promise<boolean> {
  resolver.jsonSchemaEnabledPromise ??= readActivePresetValues([
    "jsonSchemaEnabled",
  ]).then((preset) => preset?.jsonSchemaEnabled ?? false);
  return (await resolver.jsonSchemaEnabledPromise) || Boolean(arg.schema);
}

async function buildExtractedJsonChunk(
  readed: Record<string, string>,
  state: ChatStreamState,
  arg: RequestDataArgumentExtended,
  resolver: StreamResolverState,
): Promise<Record<string, string> | null> {
  if (!arg.extractJson) return null;
  const extractEnabled = await shouldExtractStructuredJson(arg, resolver);
  if (!extractEnabled) return null;
  const parserContext = await (resolver.parserContextPromise ??=
    resolveRequestParserContext(arg));
  const jsonReaded: Record<string, string> = {};
  for (const key in readed) {
    if (key.startsWith("__")) continue;
    jsonReaded[key] = extractJSON(readed[key], arg.extractJson, parserContext);
  }
  if (state.hasToolCalls) {
    jsonReaded["__tool_calls"] = readed["__tool_calls"];
  }
  if (readed["__finish_reason"]) {
    jsonReaded["__finish_reason"] = readed["__finish_reason"];
  }
  return jsonReaded;
}

type BuildEmittedChunkContext = {
  readed: Record<string, string>;
  currentReasoning: string;
  state: ChatStreamState;
  arg: RequestDataArgumentExtended;
  resolver: StreamResolverState;
};

async function buildEmittedChunk(
  context: BuildEmittedChunkContext,
): Promise<Record<string, string>> {
  const { readed, currentReasoning, state, arg, resolver } = context;
  const extracted = await buildExtractedJsonChunk(readed, state, arg, resolver);
  if (extracted) return extracted;
  if (currentReasoning) {
    return buildThoughtsChunk(
      readed["0"] ?? "",
      currentReasoning,
      readed,
      state.hasToolCalls,
    );
  }
  return readed;
}

type ChatStreamRuntime = {
  arg: RequestDataArgumentExtended;
  state: ChatStreamState;
  resolver: StreamResolverState;
  decoder: TextDecoder;
  buffer: string;
  done: boolean;
};

async function emitCurrentStreamChunk(
  runtime: ChatStreamRuntime,
  control: TransformStreamDefaultController<StreamResponseChunk>,
): Promise<void> {
  const { readed, currentReasoning } = buildReadedContent(
    runtime.state,
    runtime.arg,
  );
  const emitted = await buildEmittedChunk({
    readed,
    currentReasoning,
    state: runtime.state,
    arg: runtime.arg,
    resolver: runtime.resolver,
  });
  control.enqueue(emitted);
}

async function processBufferedEvents(
  runtime: ChatStreamRuntime,
  control: TransformStreamDefaultController<StreamResponseChunk>,
  flushRemainder = false,
): Promise<void> {
  if (runtime.done) return;
  let hasNewData = false;
  const eventBoundary = /\r\n\r\n|\n\n|\r\r/;

  const consumeEventBlock = (block: string) => {
    const dataLines: string[] = [];
    for (const line of block.split(/\r\n|\n|\r/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    const rawChunk = dataLines.join("\n").trim();
    if (!rawChunk) return;
    hasNewData = true;
    if (rawChunk === "[DONE]") {
      runtime.done = true;
      return;
    }
    const chunk = parseStreamChunk(rawChunk);
    if (chunk) applyStreamChunk(chunk, runtime.arg, runtime.state);
  };

  while (!runtime.done) {
    const match = eventBoundary.exec(runtime.buffer);
    if (!match || match.index === undefined) break;
    const block = runtime.buffer.slice(0, match.index);
    runtime.buffer = runtime.buffer.slice(match.index + match[0].length);
    consumeEventBlock(block);
  }

  if (flushRemainder && !runtime.done && runtime.buffer.trim()) {
    const remainder = runtime.buffer;
    runtime.buffer = "";
    consumeEventBlock(remainder);
  }

  if (!hasNewData) return;
  await emitCurrentStreamChunk(runtime, control);
}

async function transformStreamChunk(
  runtime: ChatStreamRuntime,
  chunk: Uint8Array,
  control: TransformStreamDefaultController<StreamResponseChunk>,
): Promise<void> {
  if (runtime.done) return;
  runtime.buffer += runtime.decoder.decode(chunk, { stream: true });
  await processBufferedEvents(runtime, control, false);
}

async function flushStreamChunk(
  runtime: ChatStreamRuntime,
  control: TransformStreamDefaultController<StreamResponseChunk>,
): Promise<void> {
  if (runtime.done) return;
  runtime.buffer += runtime.decoder.decode();
  if (!runtime.buffer) return;
  await processBufferedEvents(runtime, control, true);
}

export function getTranStream(
  arg: RequestDataArgumentExtended,
): TransformStream<Uint8Array, StreamResponseChunk> {
  const runtime: ChatStreamRuntime = {
    arg,
    state: {
      rawContent: {},
      structuredReasoning: "",
      reasoningFromStructured: false,
      toolCallsMap: {},
      hasToolCalls: false,
    },
    resolver: { jsonSchemaEnabledPromise: null, parserContextPromise: null },
    decoder: new TextDecoder("utf-8"),
    buffer: "",
    done: false,
  };

  return new TransformStream<Uint8Array, StreamResponseChunk>({
    async transform(chunk, control) {
      await transformStreamChunk(runtime, chunk, control);
    },
    async flush(control) {
      await flushStreamChunk(runtime, control);
    },
  });
}

function parseStoredToolCalls(raw: string | undefined): ToolCall[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    return [];
  }
  const result = storedToolCallsSchema.safeParse(parsed ?? {});
  return normalizeStoredToolCalls(result.success ? result.data : null);
}

function extractThoughts(text: string): {
  content: string;
  reasoningContent: string;
} {
  let reasoningContent = "";
  const content = text.replace(
    /<Thoughts>\n?([\s\S]*?)\n?<\/Thoughts>\n*/g,
    (_match, p1: string) => {
      reasoningContent += (reasoningContent ? "\n" : "") + p1;
      return "";
    },
  );
  return { content, reasoningContent };
}

type StreamingAssistantMessageOptions = {
  toolCalls: ToolCall[];
  content: string;
  arg: RequestDataArgumentExtended;
  simplifiedToolUse: boolean;
  deepseekThinkingType: string;
};

function buildStreamingAssistantMessage(
  options: StreamingAssistantMessageOptions,
): OpenAIChatExtra {
  const {
    toolCalls,
    content,
    arg,
    simplifiedToolUse,
    deepseekThinkingType,
  } = options;
  let assistantContent = content;
  let assistantReasoningContent = "";
  const shouldPassDeepSeekReasoning =
    arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingInput) ||
    arg.modelInfo.flags.includes(LLMFlags.kimiK3PreservedThinking) ||
    (arg.modelInfo.flags.includes(LLMFlags.deepSeekThinkingToggle) &&
      deepseekThinkingType === "enabled");

  if (shouldPassDeepSeekReasoning) {
    const extracted = extractThoughts(content);
    assistantContent = extracted.content;
    assistantReasoningContent = extracted.reasoningContent;
  }

  const assistantMessage: OpenAIChatExtra = {
    role: "assistant",
    content: simplifiedToolUse ? "" : assistantContent,
    tool_calls: toolCalls.map((call) => ({
      id: call.id,
      type: "function",
      function: {
        name: call.function.name,
        arguments: call.function.arguments,
      },
    })),
  };
  if (assistantReasoningContent) {
    assistantMessage.reasoning_content = assistantReasoningContent;
  }
  return assistantMessage;
}

type ToolStreamSettings = {
  simplifiedToolUse: boolean;
  requestRetrys: number;
  deepseekThinkingType: string;
};

type FetchToolStreamOptions = {
  replacerURL: string;
  body: OpenAIRequestBody;
  headers: Record<string, string>;
  arg: RequestDataArgumentExtended;
  networkOptions: LocalNetworkRequestOptions;
  requestRetrys: number;
};

async function fetchToolStreamResponse(
  options: FetchToolStreamOptions,
): Promise<Response | null> {
  const { replacerURL, body, headers, arg, networkOptions, requestRetrys } =
    options;
  let attempt = 0;
  while (attempt <= requestRetrys) {
    attempt++;
    const response = await fetchNative(replacerURL, {
      body: JSON.stringify(body),
      method: "POST",
      headers,
      signal: arg.abortSignal,
      chatId: arg.chatId,
      interceptor: "openai_tool",
      networkRoute: networkOptions.networkRoute,
      requestTimeoutMs: networkOptions.requestTimeoutMs,
    });
    const contentType = response.headers.get("Content-Type") ?? "";
    if (response.status === 200 && contentType.includes("text/event-stream")) {
      addFetchLog({
        body,
        response: "Streaming",
        success: true,
        url: replacerURL,
        status: response.status,
      });
      return response;
    }
  }
  return null;
}

type ToolStreamContinueContext = {
  body: OpenAIRequestBody;
  headers: Record<string, string>;
  replacerURL: string;
  arg: RequestDataArgumentExtended;
  networkOptions: LocalNetworkRequestOptions;
  settings: ToolStreamSettings;
  content: string;
  toolCalls: ToolCall[];
  prefix: string;
};

type ToolStreamContinueResult = {
  reader: ReadableStreamDefaultReader<StreamResponseChunk>;
  prefix: string;
};

async function continueAfterToolCalls(
  context: ToolStreamContinueContext,
): Promise<ToolStreamContinueResult | null> {
  const { body, arg, settings, content, toolCalls, prefix } = context;
  const messages = body.messages ?? [];
  body.messages = messages;
  messages.push(
    buildStreamingAssistantMessage({
      toolCalls,
      content,
      arg,
      simplifiedToolUse: settings.simplifiedToolUse,
      deepseekThinkingType: settings.deepseekThinkingType,
    }),
  );

  const callCodes: string[] = [];
  await runOpenAIChatToolCalls(toolCalls, {
    messages,
    arg,
    callCodes,
    emptyArguments: "skip",
  });
  body.messages = messages;

  const response = await fetchToolStreamResponse({
    replacerURL: context.replacerURL,
    body,
    headers: context.headers,
    arg,
    networkOptions: context.networkOptions,
    requestRetrys: settings.requestRetrys,
  });
  if (!response?.body) {
    void alertError("Failed to fetch model response after tool execution");
    return null;
  }

  const transtream = getTranStream(arg);
  void response.body.pipeTo(transtream.writable);
  const nextReader = transtream.readable.getReader();
  const newPrefix =
    prefix +
    (content && !settings.simplifiedToolUse ? content + "\n\n" : "") +
    callCodes.join("\n\n");
  return { reader: nextReader, prefix: newPrefix };
}

async function readToolStreamSettings(): Promise<ToolStreamSettings> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["simplifiedToolUse", "requestRetrys"]),
    readActivePresetValues(["deepseekThinkingType"], sql),
  ]);
  return {
    simplifiedToolUse: settings.simplifiedToolUse ?? false,
    requestRetrys: settings.requestRetrys ?? 2,
    deepseekThinkingType: preset?.deepseekThinkingType ?? "off",
  };
}

/**
 * Wraps a streaming response to execute tool calls and continue generation.
 * 도구 호출을 실행하고 생성을 계속하도록 스트리밍 응답을 감쌉니다.
 */
export function wrapToolStream(
  ...args: [
    stream: ReadableStream<StreamResponseChunk>,
    body: OpenAIRequestBody,
    headers: Record<string, string>,
    replacerURL: string,
    arg: RequestDataArgumentExtended,
    networkOptions?: LocalNetworkRequestOptions,
  ]
): ReadableStream<StreamResponseChunk> {
  const [stream, body, headers, replacerURL, arg, networkOptions = {}] = args;
  return new ReadableStream<StreamResponseChunk>({
    async start(controller) {
      const settings = await readToolStreamSettings();
      let reader = stream.getReader();
      let prefix = "";
      let lastValue: StreamResponseChunk | undefined;

      for (;;) {
        const { done, value } = await reader.read();
        if (!done) {
          lastValue = value;
          const outChunk: StreamResponseChunk = {
            "0": (prefix ? prefix + "\n\n" : "") + (value["0"] || ""),
          };
          if (value["__finish_reason"]) {
            outChunk["__finish_reason"] = value["__finish_reason"];
          }
          controller.enqueue(outChunk);
          continue;
        }

        const finalValue = lastValue ?? { "0": "" };
        const content = finalValue["0"] || "";
        const toolCalls = parseStoredToolCalls(finalValue["__tool_calls"]);
        if (toolCalls.length === 0) {
          controller.close();
          return;
        }

        const next = await continueAfterToolCalls({
          body,
          headers,
          replacerURL,
          arg,
          networkOptions,
          settings,
          content,
          toolCalls,
          prefix,
        });
        if (!next) {
          controller.close();
          return;
        }
        reader = next.reader;
        prefix = next.prefix;
        lastValue = undefined;
        controller.enqueue({ "0": prefix });
      }
    },
  });
}
