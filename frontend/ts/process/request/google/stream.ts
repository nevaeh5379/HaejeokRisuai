import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { GeminiFunctionCall, GeminiPart } from "@risuai/chat-core/googleProvider.ts";
import { addFetchLog, fetchNative } from "src/ts/core/globalApi.svelte";
import { alertError } from "src/ts/gui/alert";
import { v4 } from "uuid";
import type { LLMModel } from "src/ts/model/modellist";
import { saveInlayedSignature } from "../../files/inlays";
import { extractJSON } from "../../templates/jsonSchema";
import type {
  RequestDataArgumentExtended,
  StreamResponseChunk,
} from "../requestContracts";
import { resolveRequestParserContext } from "../requestContext";
import { bodyIntercepterStore } from "src/ts/core/stores.svelte";
import {
  googleResponseSchema,
  storedGoogleFunctionCallsSchema,
  type GoogleFunctionCallPayload,
  type GoogleResponse,
  type GoogleResponsePart,
} from "./schemas";
import {
  executeGoogleToolCalls,
  toGeminiChats,
} from "./conversation";
import type {
  GoogleChatPayload,
  GooglePartPayload,
  GoogleRequestBody,
} from "./types";
import { readPresetFields } from "../openAI/shared";

export function initStreamState(
  state?: StreamResponseChunk,
): StreamResponseChunk {
  if (!state) {
    return {
      __sign_text: "",
      __sign_function: "",
      __last_thought: "",
      __thoughts: "",
      __tool_calls: "[]",
      "0": "",
    };
  }
  state["__sign_text"] = state["__sign_text"] || "";
  state["__sign_function"] = state["__sign_function"] || "";
  state["__last_thought"] = state["__last_thought"] || "";
  state["__thoughts"] = state["__thoughts"] || "";
  state["__tool_calls"] = state["__tool_calls"] || "[]";
  state["0"] = state["0"] || "";
  return state;
}

function parseGoogleResponse(dataStr: string): GoogleResponse | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(dataStr);
  } catch {
    return null;
  }
  const result = googleResponseSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

function parseStoredGoogleFunctionCalls(
  raw: string | undefined,
): GoogleFunctionCallPayload[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "[]");
  } catch {
    return [];
  }
  const result = storedGoogleFunctionCallsSchema.safeParse(parsed);
  return result.success ? result.data : [];
}

async function saveStreamTextSignature(
  readed: StreamResponseChunk,
  part: GoogleResponsePart,
  modelInfo: LLMModel,
  saveSignature: boolean,
): Promise<void> {
  if (!part.thoughtSignature || !part.text) return;
  if (!saveSignature) return;
  const sigId = v4();
  await saveInlayedSignature(sigId, {
    source: modelInfo.internalID || modelInfo.id,
    sourceFormat: modelInfo.format,
    signatures: [{ type: "text", content: part.text }],
  });
  readed["0"] += `{{inlayeddata::${sigId}}}`;
}

async function saveStreamFunctionSignature(
  readed: StreamResponseChunk,
  part: GoogleResponsePart,
  modelInfo: LLMModel,
  saveSignature: boolean,
): Promise<void> {
  if (!part.thoughtSignature || !part.functionCall) return;
  if (!saveSignature) return;
  const sigId = v4();
  const call = part.functionCall;
  await saveInlayedSignature(sigId, {
    source: modelInfo.internalID || modelInfo.id,
    sourceFormat: modelInfo.format,
    signatures: [
      {
        type: "function",
        content: `${call.name}(${JSON.stringify(call.args)})`,
      },
    ],
  });
  readed["0"] += `{{inlayeddata::${sigId}}}`;
}

function applyStreamTextPart(
  readed: StreamResponseChunk,
  part: GoogleResponsePart,
  modelInfo: LLMModel,
  saveSignature: boolean,
): void {
  if (!part.text) return;
  readed["__thoughts"] += readed["__last_thought"];
  readed["__last_thought"] = "";
  if (part.thought) readed["__last_thought"] = part.text;
  else readed["0"] += part.text;
  if (part.thoughtSignature) {
    readed["__sign_text"] = part.thoughtSignature;
    void saveStreamTextSignature(readed, part, modelInfo, saveSignature);
  }
}

function applyStreamFunctionPart(
  readed: StreamResponseChunk,
  part: GoogleResponsePart,
): void {
  if (!part.functionCall) return;
  const toolCallsData = parseStoredGoogleFunctionCalls(
    readed["__tool_calls"],
  );
  toolCallsData.push(part.functionCall);
  readed["__tool_calls"] = JSON.stringify(toolCallsData);
  if (part.thoughtSignature) {
    readed["__sign_function"] = part.thoughtSignature;
  }
}

async function applyStreamJson(
  jsonData: GoogleResponse,
  readed: StreamResponseChunk,
  modelInfo: LLMModel,
  saveSignature: boolean,
): Promise<void> {
  const parts = jsonData.candidates?.[0]?.content?.parts;
  if (parts) {
    for (const part of parts) {
      applyStreamTextPart(readed, part, modelInfo, saveSignature);
      applyStreamFunctionPart(readed, part);
      if (part.thoughtSignature && part.functionCall) {
        await saveStreamFunctionSignature(
          readed,
          part,
          modelInfo,
          saveSignature,
        );
      }
    }
  }
  if (jsonData.usageMetadata) {
    readed["__usageMetadata"] = JSON.stringify(jsonData.usageMetadata);
  }
  if (jsonData.modelStatus) {
    readed["__modelStatus"] = JSON.stringify(jsonData.modelStatus);
  }
}

type GoogleTranStreamRuntime = {
  buffer: string;
  decoder: TextDecoder;
  readed: StreamResponseChunk;
  done: boolean;
  modelInfo: LLMModel;
  saveSignature: boolean;
};

async function processGoogleBufferedEvents(
  runtime: GoogleTranStreamRuntime,
  control: TransformStreamDefaultController<StreamResponseChunk>,
  flushRemainder = false,
): Promise<void> {
  if (runtime.done) return;
  let hasNewData = false;
  const eventBoundary = /\r\n\r\n|\n\n|\r\r/;

  const consumeEventBlock = async (block: string) => {
    const dataLines: string[] = [];
    for (const line of block.split(/\r\n|\n|\r/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    const dataStr = dataLines.join("\n").trim();
    if (!dataStr) return;
    if (dataStr === "[DONE]") {
      runtime.done = true;
      return;
    }
    const jsonData = parseGoogleResponse(dataStr);
    if (!jsonData) return;
    hasNewData = true;
    await applyStreamJson(
      jsonData,
      runtime.readed,
      runtime.modelInfo,
      runtime.saveSignature,
    );
  };

  while (!runtime.done) {
    const match = eventBoundary.exec(runtime.buffer);
    if (!match || match.index === undefined) break;
    const block = runtime.buffer.slice(0, match.index);
    runtime.buffer = runtime.buffer.slice(match.index + match[0].length);
    await consumeEventBlock(block);
  }

  if (flushRemainder && !runtime.done && runtime.buffer.trim()) {
    const remainder = runtime.buffer;
    runtime.buffer = "";
    await consumeEventBlock(remainder);
  }

  if (!hasNewData) return;
  control.enqueue({ ...runtime.readed });
}

async function transformGoogleStreamChunk(
  runtime: GoogleTranStreamRuntime,
  chunk: Uint8Array,
  control: TransformStreamDefaultController<StreamResponseChunk>,
): Promise<void> {
  if (runtime.done) return;
  runtime.buffer += runtime.decoder.decode(chunk, { stream: true });
  await processGoogleBufferedEvents(runtime, control, false);
}

async function flushGoogleStreamChunk(
  runtime: GoogleTranStreamRuntime,
  control: TransformStreamDefaultController<StreamResponseChunk>,
): Promise<void> {
  if (runtime.done) return;
  runtime.buffer += runtime.decoder.decode();
  if (!runtime.buffer) return;
  await processGoogleBufferedEvents(runtime, control, true);
}

export function getGoogleTranStream(args: {
  modelInfo: LLMModel;
  saveSignature: boolean;
}): TransformStream<Uint8Array, StreamResponseChunk> {
  const runtime: GoogleTranStreamRuntime = {
    buffer: "",
    decoder: new TextDecoder("utf-8"),
    readed: initStreamState(),
    done: false,
    modelInfo: args.modelInfo,
    saveSignature: args.saveSignature,
  };
  return new TransformStream<Uint8Array, StreamResponseChunk>({
    async transform(chunk, control) {
      await transformGoogleStreamChunk(runtime, chunk, control);
    },
    async flush(control) {
      await flushGoogleStreamChunk(runtime, control);
    },
  });
}

type GoogleToolStreamSettings = {
  simplifiedToolUse: boolean;
  requestRetrys: number;
  streamGeminiThoughts: boolean;
  jsonSchemaEnabled: boolean;
};

async function readGoogleStreamSettings(): Promise<GoogleToolStreamSettings> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
      "simplifiedToolUse",
      "requestRetrys",
      "streamGeminiThoughts",
    ]),
    readPresetFields<keyof PresetFields>(["jsonSchemaEnabled"], sql),
  ]);
  return {
    simplifiedToolUse: settings.simplifiedToolUse ?? false,
    requestRetrys: settings.requestRetrys ?? 2,
    streamGeminiThoughts: settings.streamGeminiThoughts ?? false,
    jsonSchemaEnabled: preset?.jsonSchemaEnabled ?? false,
  };
}

type GoogleAssistantPartsOptions = {
  calls: GoogleFunctionCallPayload[];
  content: string;
  signText: string;
  signFunction: string;
  simplifiedToolUse: boolean;
};

function buildGoogleAssistantParts(
  options: GoogleAssistantPartsOptions,
): GooglePartPayload[] {
  const { calls, content, signText, signFunction, simplifiedToolUse } = options;
  if (simplifiedToolUse) {
    return calls.map((call) => ({
      functionCall: { name: call.name, args: call.args },
    }));
  }
  const parts: GooglePartPayload[] = [
    {
      text: content,
      ...(signText ? { thoughtSignature: signText } : {}),
    },
  ];
  calls.forEach((call, index) => {
    parts.push({
      functionCall: { name: call.name, args: call.args },
      ...(index === 0 && signFunction
        ? { thoughtSignature: signFunction }
        : {}),
    });
  });
  return parts;
}

type AppendGoogleModelResponseOptions = GoogleAssistantPartsOptions & {
  chat: GoogleChatPayload[];
};

function appendGoogleModelResponse(
  options: AppendGoogleModelResponseOptions,
): void {
  const { chat } = options;
  chat.push({
    role: "model",
    parts: buildGoogleAssistantParts(options),
  });
  if (chat.length >= 2 && chat[chat.length - 2].role === "model") {
    chat[chat.length - 2].parts = chat[chat.length - 2].parts.concat(
      chat[chat.length - 1].parts,
    );
    chat.pop();
  }
}

type FetchGoogleToolStreamOptions = {
  url: string;
  body: GoogleRequestBody;
  headers: Record<string, string>;
  arg: RequestDataArgumentExtended;
  requestRetrys: number;
};

async function fetchGoogleToolStream(
  options: FetchGoogleToolStreamOptions,
): Promise<Response | null> {
  const { url, body, headers, arg, requestRetrys } = options;
  let attempt = 0;
  while (attempt <= requestRetrys) {
    attempt++;
    const response = await fetchNative(url, {
      headers,
      body: JSON.stringify(body),
      method: "POST",
      chatId: arg.chatId,
      signal: arg.abortSignal,
      interceptor: "gemini_tool",
    });
    if (response.status === 200) {
      addFetchLog({
        body,
        response: "Streaming",
        success: true,
        url,
        status: response.status,
      });
      return response;
    }
  }
  return null;
}

type GoogleToolStreamContext = {
  body: GoogleRequestBody;
  headers: Record<string, string>;
  url: string;
  arg: RequestDataArgumentExtended;
  settings: GoogleToolStreamSettings;
  content: string;
  thoughts: string;
  lastThought: string;
  signText: string;
  signFunction: string;
  calls: GoogleFunctionCallPayload[];
  prefix: string;
  controller: ReadableStreamDefaultController<StreamResponseChunk>;
};

async function continueGoogleToolStream(
  context: GoogleToolStreamContext,
): Promise<{
  reader: ReadableStreamDefaultReader<StreamResponseChunk>;
  prefix: string;
} | null> {
  const { body, headers, url, arg, settings, calls, prefix, controller } =
    context;
  const chat = body.contents;
  appendGoogleModelResponse({
    chat,
    calls,
    content: context.content,
    signText: context.signText,
    signFunction: context.signFunction,
    simplifiedToolUse: settings.simplifiedToolUse,
  });
  const { functionParts, callCodes } = await executeGoogleToolCalls(
    calls,
    arg,
  );
  chat.push({ parts: functionParts });
  body.contents = chat;
  headers["Content-Type"] = "application/json";

  const response = await fetchGoogleToolStream({
    url,
    body,
    headers,
    arg,
    requestRetrys: settings.requestRetrys,
  });
  if (!response?.body) {
    void alertError("Failed to fetch model response after tool execution");
    return null;
  }
  const transtream = getGoogleTranStream({
    modelInfo: arg.modelInfo,
    saveSignature: arg.saveSignatures ?? false,
  });
  void response.body.pipeTo(transtream.writable);
  let newPrefix = prefix;
  if (settings.simplifiedToolUse) {
    newPrefix += callCodes.join("\n\n");
  } else {
    const combinedThoughts = context.thoughts + context.lastThought;
    newPrefix +=
      (combinedThoughts
        ? `<Thoughts>\n\n${combinedThoughts}\n\n</Thoughts>\n\n`
        : "") +
      (context.content ? context.content + "\n\n" : "") +
      callCodes.join("\n\n");
  }
  controller.enqueue({ "0": newPrefix });
  return { reader: transtream.readable.getReader(), prefix: newPrefix };
}

async function notifyGoogleStreamInterceptors(
  value: StreamResponseChunk,
): Promise<void> {
  for (const interceptor of bodyIntercepterStore) {
    try {
      await interceptor.callback(value, "meta_gemini_stream");
    } catch (error) {
      console.error(error);
    }
  }
}

type EnqueueGoogleStreamChunkOptions = {
  controller: ReadableStreamDefaultController<StreamResponseChunk>;
  prefix: string;
  content: string;
  thoughts: string;
  lastThought: string;
  streamGeminiThoughts: boolean;
};

function enqueueGoogleStreamChunk(
  options: EnqueueGoogleStreamChunkOptions,
): void {
  const {
    controller,
    prefix,
    content,
    thoughts,
    lastThought,
    streamGeminiThoughts,
  } = options;
  const prefixPart = prefix ? prefix + "\n\n" : "";
  if (streamGeminiThoughts) {
    controller.enqueue({
      "0":
        prefixPart +
        (thoughts ? `<Thoughts>\n\n${thoughts}\n\n</Thoughts>\n\n` : "") +
        (lastThought ? lastThought + "\n\n" : "") +
        content,
    });
    return;
  }
  const combinedThoughts = thoughts + lastThought;
  controller.enqueue({
    "0":
      prefixPart +
      (combinedThoughts
        ? `<Thoughts>\n\n${combinedThoughts}\n\n</Thoughts>\n\n`
        : "") +
      content,
  });
}

export type WrapGoogleToolStreamOptions = {
  stream: ReadableStream<StreamResponseChunk>;
  body: GoogleRequestBody;
  headers: Record<string, string>;
  url: string;
  arg: RequestDataArgumentExtended;
};

async function extractGoogleJsonState(
  state: StreamResponseChunk,
  arg: RequestDataArgumentExtended,
  settings: GoogleToolStreamSettings,
): Promise<void> {
  if (!arg.extractJson) return;
  if (!settings.jsonSchemaEnabled && !arg.schema) return;
  state["0"] = extractJSON(
    state["0"],
    arg.extractJson,
    await resolveRequestParserContext(arg),
  );
}

async function runGoogleToolStream(
  options: WrapGoogleToolStreamOptions,
  controller: ReadableStreamDefaultController<StreamResponseChunk>,
): Promise<void> {
  const { stream, body, headers, url, arg } = options;
  const settings = await readGoogleStreamSettings();
  let reader = stream.getReader();
  let prefix = "";
  let lastValue = initStreamState();

  for (;;) {
    const { done, value } = await reader.read();
    let state = initStreamState(value);
    await extractGoogleJsonState(state, arg, settings);

    if (!done) {
      lastValue = state;
      enqueueGoogleStreamChunk({
        controller,
        prefix,
        content: state["0"],
        thoughts: state["__thoughts"],
        lastThought: state["__last_thought"],
        streamGeminiThoughts: settings.streamGeminiThoughts,
      });
      continue;
    }

    state = initStreamState(lastValue);
    const calls = parseStoredGoogleFunctionCalls(state["__tool_calls"]);
    if (calls.length === 0) {
      await notifyGoogleStreamInterceptors(state);
      controller.close();
      return;
    }
    const continuation = await continueGoogleToolStream({
      body,
      headers,
      url,
      arg,
      settings,
      content: state["0"],
      thoughts: state["__thoughts"],
      lastThought: state["__last_thought"],
      signText: state["__sign_text"],
      signFunction: state["__sign_function"],
      calls,
      prefix,
      controller,
    });
    if (!continuation) {
      controller.close();
      return;
    }
    reader = continuation.reader;
    prefix = continuation.prefix;
    lastValue = initStreamState();
  }
}

export function wrapGoogleToolStream(
  options: WrapGoogleToolStreamOptions,
): ReadableStream<StreamResponseChunk> {
  return new ReadableStream<StreamResponseChunk>({
    async start(controller) {
      await runGoogleToolStream(options, controller);
    },
  });
}

export function toGeminiPartList(parts: GooglePartPayload[]): GeminiPart[] {
  return parts;
}

export function toGeminiCallList(
  calls: GoogleFunctionCallPayload[],
): GeminiFunctionCall[] {
  return calls;
}

export function toGeminiChatList(
  chats: GoogleChatPayload[],
): ReturnType<typeof toGeminiChats> {
  return toGeminiChats(chats);
}
