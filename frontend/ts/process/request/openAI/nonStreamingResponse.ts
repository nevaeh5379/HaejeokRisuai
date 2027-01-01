import {
  parseResponseWithRaw,
  stringifyBoundaryResponse,
  type RequestBoundaryResponse,
} from "../../boundaries/request";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import * as m from "src/paraglide/messages";
import { formatOpenAIReasoningText } from "@risuai/chat-core/openAIProvider.ts";
import { alertError } from "src/ts/gui/alert";
import { LLMFlags } from "src/ts/model/modellist";

import { extractJSON } from "../../templates/jsonSchema";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import { resolveRequestParserContext } from "../requestContext";
import {
  openAIChatCompletionResponseSchema,
  openAIErrorResponseSchema,
  type OpenAIChatCompletionResponse,
  type OpenAIResponseChoice,
  type OpenAIResponseToolCall,
} from "./schemas";
import { runOpenAIChatToolCalls } from "./toolExecution";
import type { OpenAIChatExtra, OpenAIRequestBody, ToolCall } from "./types";

export interface InterpretOpenAINonStreamingOptions {
  ok: boolean;
  data: RequestBoundaryResponse["data"];
  body: OpenAIRequestBody;
  arg: RequestDataArgumentExtended;
  retry: () => Promise<requestDataResponse>;
}

type ResponseMessage = NonNullable<
  NonNullable<OpenAIChatCompletionResponse["choices"]>[number]["message"]
>;

function toChatRole(role: string | undefined): OpenAIChatExtra["role"] {
  switch (role) {
    case "system":
    case "user":
    case "assistant":
    case "function":
    case "developer":
    case "tool":
      return role;
    default:
      return "assistant";
  }
}

function mapResponseToolCalls(
  toolCalls: OpenAIResponseToolCall[] | undefined,
): ToolCall[] {
  if (!toolCalls) return [];
  return toolCalls.map((call) => ({
    id: call.id ?? "",
    type: "function",
    function: {
      name: call.function?.name ?? "",
      arguments: call.function?.arguments ?? "",
    },
  }));
}

function collectAllToolCalls(
  response: OpenAIChatCompletionResponse,
): ToolCall[] {
  const collected: ToolCall[] = [];
  for (const choice of response.choices ?? []) {
    collected.push(...mapResponseToolCalls(choice.message?.tool_calls));
  }
  return collected;
}

function buildAssistantMessage(
  message: ResponseMessage,
  allToolCalls: ToolCall[],
): OpenAIChatExtra {
  const assistantMessage: OpenAIChatExtra = {
    role: toChatRole(message.role),
    content: message.content ?? "",
    name: message.name,
    reasoning_content: message.reasoning_content ?? message.reasoning ?? "",
  };
  if (allToolCalls.length > 0) assistantMessage.tool_calls = allToolCalls;
  return assistantMessage;
}

function shouldExtractResponseJson(
  arg: RequestDataArgumentExtended,
  jsonSchemaEnabled: boolean,
): boolean {
  return Boolean(arg.extractJson) && (jsonSchemaEnabled || Boolean(arg.schema));
}

async function extractTextChoiceJson(
  text: string,
  extractJsonKey: string,
  arg: RequestDataArgumentExtended,
): Promise<string> {
  return extractJSON(
    text,
    extractJsonKey,
    await resolveRequestParserContext(arg),
  );
}

async function extractMessageChoiceJson(
  first: OpenAIResponseChoice | undefined,
  extractJsonKey: string,
  arg: RequestDataArgumentExtended,
): Promise<string> {
  if (!first?.message) throw new Error("Missing response message");
  return extractJSON(
    typeof first.message.content === "string" ? first.message.content : "",
    extractJsonKey,
    await resolveRequestParserContext(arg),
  );
}

async function processTextResponse(
  response: OpenAIChatCompletionResponse,
  arg: RequestDataArgumentExtended,
  jsonSchemaEnabled: boolean,
): Promise<string> {
  const first = response.choices?.[0];
  const extractKey = shouldExtractResponseJson(arg, jsonSchemaEnabled)
    ? arg.extractJson
    : undefined;
  if (first?.text) {
    if (!extractKey) return first.text;
    return await extractTextChoiceJson(first.text, extractKey, arg);
  }
  if (extractKey) return await extractMessageChoiceJson(first, extractKey, arg);
  return formatOpenAIReasoningText(response, {
    deepSeekThinkingOutput: arg.modelInfo.flags.includes(
      LLMFlags.deepSeekThinkingOutput,
    ),
  });
}

async function retryAfterToolExecution(
  retry: () => Promise<requestDataResponse>,
  requestRetrys: number,
): Promise<requestDataResponse> {
  let attempt = 1;
  let result = await retry();
  while (result.type === "fail" && attempt <= requestRetrys) {
    attempt++;
    result = await retry();
  }
  return result;
}

type ToolCallResponseContext = {
  response: OpenAIChatCompletionResponse;
  assistantMessage: OpenAIChatExtra;
  allToolCalls: ToolCall[];
  options: InterpretOpenAINonStreamingOptions;
  jsonSchemaEnabled: boolean;
  simplifiedToolUse: boolean;
  requestRetrys: number;
};

async function handleToolCallResponse(
  context: ToolCallResponseContext,
): Promise<requestDataResponse> {
  const {
    response,
    assistantMessage,
    allToolCalls,
    options,
    jsonSchemaEnabled,
    simplifiedToolUse,
    requestRetrys,
  } = context;
  const { body, arg, retry } = options;
  const messages = body.messages ?? [];
  body.messages = messages;
  messages.push(assistantMessage);
  const lastMessage = messages[messages.length - 1];
  if (simplifiedToolUse && lastMessage.content) lastMessage.content = "";

  const callCodes: string[] = [];
  await runOpenAIChatToolCalls(allToolCalls, {
    messages,
    arg,
    callCodes,
    emptyArguments: "object",
  });
  body.messages = messages;

  const resRec = await retryAfterToolExecution(retry, requestRetrys);
  const callCode = callCodes.join("\n\n");
  const prefix = simplifiedToolUse
    ? ""
    : (await processTextResponse(response, arg, jsonSchemaEnabled)) + "\n\n";
  const result = prefix + callCode;

  if (resRec.type === "fail") {
    void alertError("Failed to fetch model response after tool execution");
    return { type: "success", result };
  }
  if (resRec.type === "success") {
    return { type: "success", result: result + "\n\n" + resRec.result };
  }
  return resRec;
}

async function handleMultiGenResponse(
  response: OpenAIChatCompletionResponse,
  arg: RequestDataArgumentExtended,
  jsonSchemaEnabled: boolean,
): Promise<requestDataResponse> {
  const choices = response.choices ?? [];
  const extractJsonKey = arg.extractJson;
  if (extractJsonKey && (jsonSchemaEnabled || arg.schema)) {
    const parserContext = await resolveRequestParserContext(arg);
    const result: ["char", string][] = choices.map((choice) => [
      "char",
      extractJSON(
        typeof choice.message?.content === "string" ? choice.message.content : "",
        extractJsonKey,
        parserContext,
      ),
    ]);
    return { type: "multiline", result };
  }
  const result: ["char", string][] = choices.map((choice) => [
    "char",
    typeof choice.message?.content === "string"
      ? choice.message.content
      : "",
  ]);
  return { type: "multiline", result };
}

type SuccessfulResponseContext = {
  parsed: OpenAIChatCompletionResponse | null;
  rawText: string;
  options: InterpretOpenAINonStreamingOptions;
  jsonSchemaEnabled: boolean;
  simplifiedToolUse: boolean;
  requestRetrys: number;
};

async function interpretSuccessfulResponse(
  context: SuccessfulResponseContext,
): Promise<requestDataResponse> {
  const { parsed, rawText, options, jsonSchemaEnabled, simplifiedToolUse, requestRetrys } =
    context;
  const { arg } = options;
  if (!parsed) {
    return { type: "fail", result: m.errors_httpError() + rawText };
  }
  const response = parsed;
  const allToolCalls = collectAllToolCalls(response);
  const firstMessage = response.choices?.[0]?.message;
  if (firstMessage && allToolCalls.length > 0) {
    return await handleToolCallResponse({
      response,
      assistantMessage: buildAssistantMessage(firstMessage, allToolCalls),
      allToolCalls,
      options,
      jsonSchemaEnabled,
      simplifiedToolUse,
      requestRetrys,
    });
  }

  if (arg.multiGen && response.choices) {
    return await handleMultiGenResponse(response, arg, jsonSchemaEnabled);
  }

  const result = await processTextResponse(response, arg, jsonSchemaEnabled);
  return { type: "success", result };
}

type NonStreamingSettings = {
  jsonSchemaEnabled: boolean;
  simplifiedToolUse: boolean;
  requestRetrys: number;
};

async function readNonStreamingSettings(): Promise<NonStreamingSettings> {
  const sql = await getSqlStorage();
  const activePreset = await sql.preset.active.get();
  const targetPresetId =
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ??
    null;
  const [preset, settings] = await Promise.all([
    targetPresetId
      ? sql.preset.read(targetPresetId, "jsonSchemaEnabled")
      : Promise.resolve(null),
    sql.setting.getMany(["simplifiedToolUse", "requestRetrys"]),
  ]);
  return {
    jsonSchemaEnabled: preset?.jsonSchemaEnabled ?? false,
    simplifiedToolUse: settings.simplifiedToolUse ?? false,
    requestRetrys: settings.requestRetrys ?? 2,
  };
}

export async function interpretOpenAINonStreamingResponse(
  options: InterpretOpenAINonStreamingOptions,
): Promise<requestDataResponse> {
  const { ok, data } = options;
  const settings = await readNonStreamingSettings();

  if (ok) {
    const decoded = parseResponseWithRaw(
      data,
      openAIChatCompletionResponseSchema,
    );
    try {
      return await interpretSuccessfulResponse({
        parsed: decoded.parsed,
        rawText: decoded.rawText,
        options,
        jsonSchemaEnabled: settings.jsonSchemaEnabled,
        simplifiedToolUse: settings.simplifiedToolUse,
        requestRetrys: settings.requestRetrys,
      });
    } catch {
      return {
        type: "fail",
        result: m.errors_httpError() + stringifyBoundaryResponse(data),
      };
    }
  }

  const parsedError = parseResponseWithRaw(data, openAIErrorResponseSchema);
  if (parsedError.parsed?.error?.message) {
    return {
      type: "fail",
      result: m.errors_httpError() + parsedError.parsed.error.message,
    };
  }
  return {
    type: "fail",
    result: m.errors_httpError() + parsedError.rawText,
  };
}
