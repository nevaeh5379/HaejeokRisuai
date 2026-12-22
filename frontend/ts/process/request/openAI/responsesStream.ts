import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { addFetchLog, fetchNative } from "src/ts/core/globalApi.svelte";
import { alertError } from "src/ts/gui/alert";

import { extractJSON } from "../../templates/jsonSchema";
import type {
  RequestDataArgumentExtended,
  StreamResponseChunk,
} from "../requestContracts";
import { resolveRequestParserContext } from "../requestContext";
import type { LocalNetworkRequestOptions } from "./shared";
import { readPresetFields } from "./shared";
import {
  normalizeResponsesStoredCalls,
  responsesStoredCallsSchema,
  responsesStreamEventSchema,
  type ResponsesApiResponse,
  type ResponsesStreamEvent,
} from "./schemas";
import {
  appendResponsesToolOutputs,
  extractResponsesFunctionCalls,
  extractResponsesText,
  toExternalResponsesBody,
  type ResponsesRequestBody,
} from "./responsesRequest";
import type { ResponseFunctionCallItem } from "./types";

type ResponsesStreamState = {
  buffer: string;
  text: string;
  reasoning: string;
  error: string;
  calls: Record<string, ResponseFunctionCallItem>;
  jsonSchemaEnabledPromise: Promise<boolean> | null;
  parserContextPromise: ReturnType<typeof resolveRequestParserContext> | null;
};

function appendReasoning(state: ResponsesStreamState, incoming?: string): void {
  if (!incoming) return;
  if (state.reasoning.endsWith(incoming)) return;
  if (state.reasoning) state.reasoning += "\n\n";
  state.reasoning += incoming;
}

function applyFunctionCallDelta(
  state: ResponsesStreamState,
  event: ResponsesStreamEvent,
): void {
  const key =
    event.call_id ?? event.item_id ?? event.output_index?.toString() ?? "0";
  const existing = state.calls[key] ?? {
    type: "function_call",
    call_id: event.call_id ?? key,
    name: "",
    arguments: "",
  };
  existing.arguments += event.delta ?? "";
  state.calls[key] = existing;
}

function applyOutputItemDone(
  state: ResponsesStreamState,
  event: ResponsesStreamEvent,
): void {
  const item = event.item;
  if (!item || item.type !== "function_call") return;
  if (item.id) delete state.calls[item.id];
  const callId = item.call_id ?? "";
  state.calls[callId] = {
    type: "function_call",
    call_id: callId,
    name: item.name ?? "",
    arguments: item.arguments ?? "",
    status: item.status,
  };
}

async function applyCompletedEvent(
  state: ResponsesStreamState,
  event: ResponsesStreamEvent,
  arg: RequestDataArgumentExtended,
): Promise<void> {
  const response: ResponsesApiResponse = event.response ?? {};
  const finalText = await extractResponsesText(response, arg);
  if (finalText) {
    state.text = finalText;
    if (finalText.startsWith("<Thoughts>")) state.reasoning = "";
  }
  for (const call of extractResponsesFunctionCalls(response)) {
    state.calls[call.call_id] = call;
  }
}

function applyTextStreamEvent(
  state: ResponsesStreamState,
  event: ResponsesStreamEvent,
): boolean {
  const type = event.type;
  if (
    type === "response.output_text.delta" ||
    type === "response.refusal.delta"
  ) {
    state.text += event.delta ?? "";
    return true;
  }
  if (
    type === "response.output_text.done" &&
    event.text &&
    !state.text.endsWith(event.text)
  ) {
    state.text = event.text;
    return true;
  }
  return type === "response.output_text.done";
}

function applyReasoningStreamEvent(
  state: ResponsesStreamState,
  event: ResponsesStreamEvent,
): boolean {
  const type = event.type;
  if (
    type === "response.reasoning_summary_text.delta" ||
    type === "response.reasoning_text.delta" ||
    type === "response.reasoning.delta"
  ) {
    appendReasoning(state, event.delta);
    return true;
  }
  if (
    type === "response.reasoning_summary_text.done" ||
    type === "response.reasoning_text.done"
  ) {
    if (event.text && !state.reasoning.endsWith(event.text)) {
      state.reasoning = event.text;
    }
    return true;
  }
  return false;
}

function applyToolStreamEvent(
  state: ResponsesStreamState,
  event: ResponsesStreamEvent,
): boolean {
  if (event.type === "response.function_call_arguments.delta") {
    applyFunctionCallDelta(state, event);
    return true;
  }
  if (event.type === "response.output_item.done") {
    applyOutputItemDone(state, event);
    return true;
  }
  return false;
}

function applyErrorStreamEvent(
  state: ResponsesStreamState,
  event: ResponsesStreamEvent,
): boolean {
  const type = event.type;
  if (
    type === "response.failed" ||
    type === "response.error" ||
    type === "error"
  ) {
    state.error = JSON.stringify(event.error ?? event);
    return true;
  }
  return false;
}

async function applyStreamEvent(
  state: ResponsesStreamState,
  event: ResponsesStreamEvent,
  arg: RequestDataArgumentExtended,
): Promise<void> {
  if (applyTextStreamEvent(state, event)) return;
  if (applyReasoningStreamEvent(state, event)) return;
  if (applyToolStreamEvent(state, event)) return;
  if (applyErrorStreamEvent(state, event)) return;
  if (event.type === "response.completed") {
    await applyCompletedEvent(state, event, arg);
  }
}

async function emitResponsesChunk(
  state: ResponsesStreamState,
  controller: TransformStreamDefaultController<StreamResponseChunk>,
  arg: RequestDataArgumentExtended,
): Promise<void> {
  let result = state.text;
  if (state.reasoning) {
    result = `<Thoughts>\n\n${state.reasoning}\n\n</Thoughts>\n${result}`;
  }

  if (arg.extractJson) {
    state.jsonSchemaEnabledPromise ??= readPresetFields([
      "jsonSchemaEnabled",
    ]).then((preset) => preset?.jsonSchemaEnabled ?? false);
    if ((await state.jsonSchemaEnabledPromise) || arg.schema) {
      const parserContext = await (state.parserContextPromise ??=
        resolveRequestParserContext(arg));
      result = extractJSON(result, arg.extractJson, parserContext);
    }
  }

  const chunk: Record<string, string> = { "0": state.error || result };
  if (Object.keys(state.calls).length > 0) {
    chunk["__tool_calls"] = JSON.stringify(state.calls);
  }
  controller.enqueue(chunk);
}

function parseStreamEvent(data: string): ResponsesStreamEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  const result = responsesStreamEventSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

function extractSseEventData(rawEvent: string): string | null {
  const dataLines = rawEvent
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.replace(/^data:\s?/, ""));
  if (dataLines.length === 0) return null;
  return dataLines.join("\n");
}

async function tryApplyEventData(
  state: ResponsesStreamState,
  data: string,
  arg: RequestDataArgumentExtended,
): Promise<void> {
  if (data === "[DONE]") return;
  const event = parseStreamEvent(data);
  if (!event) return;
  try {
    await applyStreamEvent(state, event, arg);
  } catch (error) {
    void error;
  }
}

async function processSingleBufferedEvent(
  state: ResponsesStreamState,
  rawEvent: string,
  controller: TransformStreamDefaultController<StreamResponseChunk>,
  arg: RequestDataArgumentExtended,
): Promise<boolean> {
  const data = extractSseEventData(rawEvent);
  if (data === null) return false;
  await tryApplyEventData(state, data, arg);
  await emitResponsesChunk(state, controller, arg);
  return true;
}

async function processBufferedEvents(
  state: ResponsesStreamState,
  controller: TransformStreamDefaultController<StreamResponseChunk>,
  arg: RequestDataArgumentExtended,
  final = false,
): Promise<boolean> {
  const events = state.buffer.split(/\r?\n\r?\n/);
  state.buffer = events.pop() ?? "";
  if (final && state.buffer.trim()) {
    events.push(state.buffer);
    state.buffer = "";
  }

  let emitted = false;
  for (const rawEvent of events) {
    const didEmit = await processSingleBufferedEvent(
      state,
      rawEvent,
      controller,
      arg,
    );
    if (didEmit) emitted = true;
  }
  return emitted;
}

export function getResponsesTranStream(
  arg: RequestDataArgumentExtended,
): TransformStream<Uint8Array, StreamResponseChunk> {
  const decoder = new TextDecoder();
  const state: ResponsesStreamState = {
    buffer: "",
    text: "",
    reasoning: "",
    error: "",
    calls: {},
    jsonSchemaEnabledPromise: null,
    parserContextPromise: null,
  };

  return new TransformStream<Uint8Array, StreamResponseChunk>({
    async transform(chunk, controller) {
      state.buffer += decoder.decode(chunk, { stream: true });
      await processBufferedEvents(state, controller, arg);
    },
    async flush(controller) {
      state.buffer += decoder.decode();
      if (!(await processBufferedEvents(state, controller, arg, true))) {
        await emitResponsesChunk(state, controller, arg);
      }
    },
  });
}

export type WrapResponsesToolStreamOptions = {
  stream: ReadableStream<StreamResponseChunk>;
  body: ResponsesRequestBody;
  headers: Record<string, string>;
  requestURL: string;
  arg: RequestDataArgumentExtended;
  networkOptions: LocalNetworkRequestOptions;
};

function readChunkText(chunk: StreamResponseChunk): string {
  return chunk["0"] || "";
}

function parseStoredResponsesCalls(
  raw: string | undefined,
): ResponseFunctionCallItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    return [];
  }
  const result = responsesStoredCallsSchema.safeParse(parsed ?? {});
  return normalizeResponsesStoredCalls(result.success ? result.data : null);
}

async function fetchToolStreamResponse(
  options: WrapResponsesToolStreamOptions,
  requestRetrys: number,
): Promise<Response | null> {
  let attempt = 0;
  while (attempt <= requestRetrys) {
    attempt++;
    const response = await fetchNative(options.requestURL, {
      body: JSON.stringify(toExternalResponsesBody(options.body)),
      method: "POST",
      headers: options.headers,
      signal: options.arg.abortSignal,
      chatId: options.arg.chatId,
      interceptor: "openai_response_api_tool",
      networkRoute: options.networkOptions.networkRoute,
      requestTimeoutMs: options.networkOptions.requestTimeoutMs,
    });
    const contentType = response.headers.get("Content-Type") ?? "";
    if (
      response.status === 200 &&
      contentType.includes("text/event-stream")
    ) {
      return response;
    }
  }
  return null;
}

type ContinueResponsesToolStreamContext = {
  options: WrapResponsesToolStreamOptions;
  calls: ResponseFunctionCallItem[];
  lastValue: StreamResponseChunk;
  prefix: string;
  controller: ReadableStreamDefaultController<StreamResponseChunk>;
};

async function continueResponsesToolStream(
  context: ContinueResponsesToolStreamContext,
): Promise<{
  reader: ReadableStreamDefaultReader<StreamResponseChunk>;
  prefix: string;
} | null> {
  const { options, calls, lastValue, prefix, controller } = context;
  const requestRetrys =
    (await (await getSqlStorage()).setting.get("requestRetrys")) ?? 2;
  options.body.__lastOutput = calls.map((call) => ({
    type: "function_call",
    call_id: call.call_id,
    name: call.name,
    arguments: call.arguments,
    status: "completed",
  }));
  const callPrefix = await appendResponsesToolOutputs(
    options.body,
    calls,
    options.arg,
    readChunkText(lastValue),
  );
  delete options.body.__lastOutput;
  const nextPrefix =
    prefix + (prefix && callPrefix ? "\n\n" : "") + callPrefix;
  if (nextPrefix) controller.enqueue({ "0": nextPrefix });

  const response = await fetchToolStreamResponse(options, requestRetrys);
  if (!response?.body) {
    void alertError("Failed to fetch model response after tool execution");
    return null;
  }

  addFetchLog({
    body: toExternalResponsesBody(options.body),
    response: "Streaming",
    success: true,
    url: options.requestURL,
    status: response.status,
  });

  const transtream = getResponsesTranStream(options.arg);
  void response.body.pipeTo(transtream.writable);
  return { reader: transtream.readable.getReader(), prefix: nextPrefix };
}

export function wrapResponsesToolStream(
  options: WrapResponsesToolStreamOptions,
): ReadableStream<StreamResponseChunk> {
  return new ReadableStream<StreamResponseChunk>({
    async start(controller) {
      let reader = options.stream.getReader();
      let prefix = "";
      let lastValue: StreamResponseChunk = { "0": "" };

      for (;;) {
        const { done, value } = await reader.read();
        if (!done) {
          lastValue = value;
          controller.enqueue({
            "0":
              (prefix ? prefix + "\n\n" : "") + readChunkText(value),
          });
          continue;
        }

        const calls = parseStoredResponsesCalls(lastValue["__tool_calls"]);
        if (calls.length === 0) {
          controller.close();
          return;
        }

        const continuation = await continueResponsesToolStream({
          options,
          calls,
          lastValue,
          prefix,
          controller,
        });
        if (!continuation) {
          controller.close();
          return;
        }
        reader = continuation.reader;
        prefix = continuation.prefix;
        lastValue = { "0": "" };
      }
    },
  });
}
