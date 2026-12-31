import { z } from "zod";
import type { OobaChatCompletionRequestParams } from "../protocol/domain/ooba.ts";
import type { MultiModal } from "./types.ts";
import { resolveNanoGPTTransportUrl } from "./nanoGPTProvider.ts";

export interface OpenAIToolCallLike {
  id?: string | null;
  type?: string;
  function?: {
    name?: string | null;
    arguments?: string;
  };
}

export type OpenAIToolDefinition = {
  type: "function";
  function: {
    name: string;
    description?: string;
    /** JSON Schema for the tool parameters. */
    parameters?: object;
  };
};

export interface OpenAIStreamingToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

const DEFAULT_OPENAI_CHAT_COMPLETIONS_URL =
  "https://api.openai.com/v1/chat/completions";
const DEFAULT_OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const DEFAULT_OPENAI_COMPLETIONS_URL =
  "https://api.openai.com/v1/completions";

const openAIToolCallFnSchema = z.strictObject({
  name: z.string().optional(),
  arguments: z.string().optional(),
});

const openAIToolCallSchema = z.strictObject({
  id: z.string().optional(),
  type: z.string().optional(),
  function: openAIToolCallFnSchema.optional(),
});

const openAIToolCallsResponseSchema = z.strictObject({
  choices: z.array(
    z.strictObject({
      message: z
        .strictObject({
          tool_calls: z.array(openAIToolCallSchema).optional(),
        })
        .optional(),
    }),
  ),
});

const openAIReasoningContentPartSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
});

const openAIReasoningResponseSchema = z.object({
  choices: z
    .array(
      z
        .object({
          reasoning_content: z.string().nullish(),
          message: z
            .object({
              content: z
                .union([
                  z.string(),
                  z.array(openAIReasoningContentPartSchema),
                  z.null(),
                ])
                .optional(),
              reasoning_content: z.string().nullish(),
              reasoning: z.string().nullish(),
            })
            .optional(),
        })
        .optional(),
    )
    .optional(),
});

function toOpenAIToolCallLike(
  toolCall: z.infer<typeof openAIToolCallSchema>,
): OpenAIToolCallLike {
  const like: OpenAIToolCallLike = {};
  if (toolCall.id !== undefined) like.id = toolCall.id;
  if (toolCall.type !== undefined) like.type = toolCall.type;
  if (toolCall.function !== undefined) {
    const fnResult: { name?: string | null; arguments?: string } = {};
    if (toolCall.function.name !== undefined) {
      fnResult.name = toolCall.function.name;
    }
    if (toolCall.function.arguments !== undefined) {
      fnResult.arguments = toolCall.function.arguments;
    }
    like.function = fnResult;
  }
  return like;
}

function collectOpenAIToolCalls(data: unknown): OpenAIToolCallLike[] {
  const parsed = openAIToolCallsResponseSchema.safeParse(data);
  if (!parsed.success) return [];

  const collected: OpenAIToolCallLike[] = [];
  for (const choice of parsed.data.choices) {
    for (const toolCall of choice.message?.tool_calls ?? []) {
      collected.push(toOpenAIToolCallLike(toolCall));
    }
  }
  return collected;
}

function appendOpenAIStreamingFragment(
  current: string,
  incoming?: string,
): string {
  if (!incoming) return current;
  if (incoming.length > current.length && incoming.startsWith(current)) {
    return incoming;
  }

  return current + incoming;
}

function createStreamingToolCall(
  toolCall: OpenAIStreamingToolCallDelta,
): OpenAIToolCallLike {
  return {
    id: toolCall.id || null,
    type: "function",
    function: { name: null, arguments: "" },
  };
}

function applyToolCallFunctionDelta(
  entry: OpenAIToolCallLike,
  fn: { name?: string; arguments?: string },
): void {
  const currentFn = entry.function ?? { arguments: "" };
  if (fn.name) currentFn.name = fn.name;
  if (fn.arguments) {
    currentFn.arguments = appendOpenAIStreamingFragment(
      currentFn.arguments ?? "",
      fn.arguments,
    );
  }
  entry.function = currentFn;
}

function applyToolCallDelta(
  merged: Map<number, OpenAIToolCallLike>,
  toolCall: OpenAIStreamingToolCallDelta,
): void {
  const index = toolCall.index ?? 0;
  let entry = merged.get(index);
  if (!entry) {
    entry = createStreamingToolCall(toolCall);
    merged.set(index, entry);
  }

  if (toolCall.id) entry.id = toolCall.id;
  if (toolCall.function) applyToolCallFunctionDelta(entry, toolCall.function);
}

function toolCallMapFromRecord(
  current: Record<number, OpenAIToolCallLike>,
): Map<number, OpenAIToolCallLike> {
  const merged = new Map<number, OpenAIToolCallLike>();
  for (const [key, value] of Object.entries(current)) {
    merged.set(Number(key), value);
  }
  return merged;
}

function toolCallRecordFromMap(
  merged: Map<number, OpenAIToolCallLike>,
): Record<number, OpenAIToolCallLike> {
  const result: Record<number, OpenAIToolCallLike> = {};
  for (const [key, value] of merged) result[key] = value;
  return result;
}

function mergeOpenAIStreamingToolCallDeltas(
  current: Record<number, OpenAIToolCallLike>,
  deltas?: OpenAIStreamingToolCallDelta[],
): Record<number, OpenAIToolCallLike> {
  const merged = toolCallMapFromRecord(current);
  if (!Array.isArray(deltas)) return toolCallRecordFromMap(merged);

  for (const toolCall of deltas) applyToolCallDelta(merged, toolCall);
  return toolCallRecordFromMap(merged);
}

const OPENAI_MODEL_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  gpt35: "gpt-3.5-turbo",
  gpt35_0613: "gpt-3.5-turbo-0613",
  gpt35_16k: "gpt-3.5-turbo-16k",
  gpt35_16k_0613: "gpt-3.5-turbo-16k-0613",
  gpt4: "gpt-4",
  gpt45: "gpt-4.5-preview",
  gpt4_32k: "gpt-4-32k",
  gpt4_0613: "gpt-4-0613",
  gpt4_32k_0613: "gpt-4-32k-0613",
  gpt4_1106: "gpt-4-1106-preview",
  gpt4_0125: "gpt-4-0125-preview",
  gptvi4_1106: "gpt-4-vision-preview",
  gpt35_0125: "gpt-3.5-turbo-0125",
  gpt35_1106: "gpt-3.5-turbo-1106",
  gpt35_0301: "gpt-3.5-turbo-0301",
  gpt4_0314: "gpt-4-0314",
  gpt4_turbo_20240409: "gpt-4-turbo-2024-04-09",
  gpt4_turbo: "gpt-4-turbo",
  gpt4o: "gpt-4o",
  "gpt4o-2024-05-13": "gpt-4o-2024-05-13",
  gpt4om: "gpt-4o-mini",
  "gpt4om-2024-07-18": "gpt-4o-mini-2024-07-18",
  "gpt4o-2024-08-06": "gpt-4o-2024-08-06",
  "gpt4o-2024-11-20": "gpt-4o-2024-11-20",
  "gpt4o-chatgpt": "chatgpt-4o-latest",
  "gpt4o1-preview": "o1-preview",
  "gpt4o1-mini": "o1-mini",
});

export type OpenAIProviderContentPart =
  | { type: "text"; text: string }
  | { type: "image" | "image_url"; image_url: { url: string; detail: string } };

export interface OpenAIProviderMessage {
  role: string;
  content: string | OpenAIProviderContentPart[];
  name?: string;
  memo?: string;
  removable?: boolean;
  attr?: string[];
  multimodals?: MultiModal[];
  thoughts?: string[];
  cachePoint?: boolean;
  prefix?: boolean;
  reasoning_content?: string;
  tool_calls?: OpenAIToolCallLike[];
}

export interface OpenAINormalizeOptions {
  newOAIHandle?: boolean;
  deepSeekPrefix?: boolean;
  deepSeekThinkingInput?: boolean;
  reverseProxyOobaMode?: boolean;
  developerRole?: boolean;
}

function applyNewOAIHandleFields(
  message: OpenAIProviderMessage,
  options: OpenAINormalizeOptions,
): void {
  const keepsExampleName =
    message.name !== undefined &&
    message.name.startsWith("example_") &&
    options.newOAIHandle;
  if (!keepsExampleName) message.name = undefined;

  if (options.newOAIHandle && message.memo?.startsWith("NewChat")) {
    message.content = "";
  }
}

function applyDeepSeekFields(
  message: OpenAIProviderMessage,
  index: number,
  total: number,
  options: OpenAINormalizeOptions,
): void {
  if (index !== total - 1) return;
  if (options.deepSeekPrefix && message.role === "assistant") {
    message.prefix = true;
  }
  if (
    options.deepSeekThinkingInput &&
    message.role === "assistant" &&
    Array.isArray(message.thoughts) &&
    message.thoughts.length > 0
  ) {
    message.reasoning_content = message.thoughts.join("\n");
  }
}

function deleteProviderOnlyFields(message: OpenAIProviderMessage): void {
  delete message.memo;
  delete message.removable;
  delete message.attr;
  delete message.multimodals;
  delete message.thoughts;
  delete message.cachePoint;
}

function normalizeNonFunctionMessage(
  message: OpenAIProviderMessage,
  index: number,
  total: number,
  options: OpenAINormalizeOptions,
): void {
  applyNewOAIHandleFields(message, options);
  applyDeepSeekFields(message, index, total, options);
  deleteProviderOnlyFields(message);
}

function collectOobaSystemPrompt(
  message: OpenAIProviderMessage,
  options: OpenAINormalizeOptions,
  oobaSystemPrompts: string[],
): void {
  if (!options.reverseProxyOobaMode || message.role !== "system") return;
  if (typeof message.content !== "string") return;

  oobaSystemPrompts.push(message.content);
  message.content = "";
}

function shouldKeepNormalizedMessage(message: OpenAIProviderMessage): boolean {
  return (
    message.content !== "" ||
    Boolean(message.multimodals?.length) ||
    Boolean(message.tool_calls) ||
    message.role === "tool"
  );
}

function toDeveloperRoleMessage<T extends OpenAIProviderMessage>(
  message: T,
): T {
  const mutable: OpenAIProviderMessage = message;
  if (mutable.role === "system") mutable.role = "developer";
  return message;
}

function normalizeOpenAIProviderMessages<T extends OpenAIProviderMessage>(
  messages: T[],
  options: OpenAINormalizeOptions = {},
): (T | { role: "system" | "developer"; content: string })[] {
  const oobaSystemPrompts: string[] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role !== "function") {
      normalizeNonFunctionMessage(message, i, messages.length, options);
    }
    collectOobaSystemPrompt(message, options, oobaSystemPrompts);
  }
  let result: (T | { role: "system" | "developer"; content: string })[] =
    oobaSystemPrompts.length > 0
      ? [...messages, { role: "system", content: oobaSystemPrompts.join("\n") }]
      : [...messages];

  if (options.newOAIHandle) result = result.filter(shouldKeepNormalizedMessage);
  if (options.developerRole) result = result.map(toDeveloperRoleMessage);
  return result;
}

interface OpenAIRequestModelOptions {
  aiModel?: string;
  requestModel?: string;
  openRouterRequestModel?: string;
  nanoGPTRequestModel?: string;
  internalID?: string;
}

function resolveOpenAIRequestModel(
  options: OpenAIRequestModelOptions = {},
): string | undefined {
  if (options.aiModel === "nanogpt") return options.nanoGPTRequestModel;
  if (options.aiModel === "openrouter") return options.openRouterRequestModel;

  const requestModel = options.requestModel ?? "";
  const alias = OPENAI_MODEL_ALIASES[requestModel];
  if (alias) return alias;

  return options.internalID || options.requestModel || "gpt-3.5-turbo";
}

interface OpenAIFlexProcessingOptions {
  aiModel?: string;
  url?: string;
  isOpenAIProvider?: boolean;
}

function shouldUseOpenAIFlexProcessing(
  options: OpenAIFlexProcessingOptions = {},
): boolean {
  if (options.isOpenAIProvider) return true;
  const isCustomEndpoint =
    options.aiModel === "reverse_proxy" ||
    options.aiModel?.startsWith("xcustom:::");
  if (!isCustomEndpoint) return false;

  const url = options.url;
  if (!url) return false;
  try {
    return new URL(url).hostname === "api.openai.com";
  } catch {
    return false;
  }
}

interface OpenAIEndpointOptions {
  aiModel?: string;
  customURL?: string;
  modelEndpoint?: string;
  nanoGPTUseSubscriptionEndpoint?: boolean;
  autofillRequestUrl?: boolean;
}

const OPENROUTER_CHAT_COMPLETIONS_URL =
  "https://openrouter.ai/api/v1/chat/completions";
const RISU_IDENTIFY_PREFIX = "risu::";

function resolveBaseEndpointUrl(options: OpenAIEndpointOptions): string {
  if (options.aiModel === "nanogpt") {
    return (
      resolveNanoGPTTransportUrl(
        "chat",
        Boolean(options.nanoGPTUseSubscriptionEndpoint),
      ) ?? ""
    );
  }
  if (options.aiModel === "openrouter") return OPENROUTER_CHAT_COMPLETIONS_URL;
  return options.customURL || DEFAULT_OPENAI_CHAT_COMPLETIONS_URL;
}

function autofillReverseProxyUrl(url: string): string {
  if (url.endsWith("v1")) return `${url}/chat/completions`;
  if (url.endsWith("v1/")) return `${url}chat/completions`;
  if (url.endsWith("completions") || url.endsWith("completions/")) return url;
  return url.endsWith("/") ? `${url}v1/chat/completions` : `${url}/v1/chat/completions`;
}

function resolveOpenAIRequestEndpoint(
  options: OpenAIEndpointOptions = {},
): { url: string; risuIdentify: boolean } {
  let url = resolveBaseEndpointUrl(options);
  if (options.modelEndpoint) url = options.modelEndpoint;

  let risuIdentify = false;
  if (url.startsWith(RISU_IDENTIFY_PREFIX)) {
    risuIdentify = true;
    url = url.slice(RISU_IDENTIFY_PREFIX.length);
  }
  if (options.aiModel === "reverse_proxy" && options.autofillRequestUrl) {
    url = autofillReverseProxyUrl(url);
  }

  return { url, risuIdentify };
}

interface OpenAIHeadersOptions {
  aiModel?: string;
  key?: string;
  openAIKey?: string;
  nanoGPTKey?: string;
  proxyKey?: string;
  openRouterKey?: string;
  keyIdentifier?: string;
  keyByIdentifier?: Record<string, string>;
  nanoGPTProvider?: string;
  risuIdentify?: boolean;
}

function selectProviderKey(options: OpenAIHeadersOptions): string | undefined {
  if (options.aiModel === "nanogpt") return options.nanoGPTKey;
  if (options.aiModel === "reverse_proxy") return options.proxyKey;
  if (options.aiModel === "openrouter") return options.openRouterKey;
  return options.openAIKey;
}

function selectRequestKey(options: OpenAIHeadersOptions): string | undefined {
  if (options.keyIdentifier && options.keyByIdentifier) {
    return options.keyByIdentifier[options.keyIdentifier];
  }
  return options.key ?? selectProviderKey(options);
}

function buildOpenAIRequestHeaders(
  options: OpenAIHeadersOptions = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${selectRequestKey(options) ?? ""}`,
    "Content-Type": "application/json",
  };
  if (options.aiModel === "openrouter") {
    headers["X-Title"] = "RisuAI";
    headers["HTTP-Referer"] = "https://risuai.xyz";
  }
  if (options.aiModel === "nanogpt" && options.nanoGPTProvider) {
    headers["X-Provider"] = options.nanoGPTProvider;
  }
  if (options.risuIdentify) headers["X-Proxy-Risu"] = "RisuAI";
  return headers;
}

export interface OpenRouterProviderRouting {
  order?: string[];
  only?: string[];
  ignore?: string[];
}

export interface OpenAIResponseJsonSchema {
  name: string;
  strict: boolean;
  schema: object;
}

export interface OpenAIJsonSchemaResponseFormat {
  type: "json_schema";
  json_schema: OpenAIResponseJsonSchema | null;
}

export interface OpenAIPrediction {
  type: "content";
  content: string;
}

export type OpenAIThinkingConfig =
  | { type: "enabled"; reasoning_effort: string }
  | { type: "disabled" };

export type OpenAILogitBias = Record<number, number>;

export type OpenAIRequestBodyValue =
  | string
  | number
  | boolean
  | string[]
  | OpenAILogitBias
  | OpenAIProviderMessage[]
  | OpenAIToolDefinition[]
  | OpenRouterProviderRouting
  | OpenAIJsonSchemaResponseFormat
  | OpenAIPrediction
  | OpenAIThinkingConfig;

export interface OpenAIRequestBody {
  [key: string]: OpenAIRequestBodyValue | undefined;
  model?: string;
  messages?: OpenAIProviderMessage[];
  max_tokens?: number;
  max_completion_tokens?: number;
  logit_bias?: OpenAILogitBias;
  stream?: boolean;
  service_tier?: string;
  tools?: OpenAIToolDefinition[];
  thinking?: OpenAIThinkingConfig;
  response_format?: OpenAIJsonSchemaResponseFormat;
  route?: "fallback";
  transforms?: string[];
  provider?: OpenRouterProviderRouting;
  prompt?: string;
  seed?: number;
  prediction?: OpenAIPrediction;
  temperature?: number;
  top_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  n?: number;
}

interface OpenAIPrePolicyOptions {
  useCompletionTokens?: boolean;
  generationSeed?: number;
  responseJsonSchema?: OpenAIResponseJsonSchema | null;
  prediction?: string;
  aiModel?: string;
  openRouterFallback?: boolean;
  openRouterMiddleOut?: boolean;
  openRouterProvider?: OpenRouterProviderRouting;
  instructPrompt?: string;
}

function buildOpenRouterProvider(
  configured: OpenRouterProviderRouting | undefined,
): OpenRouterProviderRouting | null {
  if (!configured) return null;

  const provider: OpenRouterProviderRouting = {};
  if (configured.order?.length) provider.order = configured.order;
  if (configured.only?.length) provider.only = configured.only;
  if (configured.ignore?.length) provider.ignore = configured.ignore;
  if (Object.keys(provider).length === 0) return null;
  return provider;
}

function applyOpenRouterBodyPolicies(
  body: OpenAIRequestBody,
  options: OpenAIPrePolicyOptions,
): void {
  if (options.openRouterFallback) body.route = "fallback";
  body.transforms = options.openRouterMiddleOut ? ["middle-out"] : [];
  const provider = buildOpenRouterProvider(options.openRouterProvider);
  if (provider) body.provider = provider;

  if (options.instructPrompt !== undefined) {
    delete body.messages;
    body.prompt = options.instructPrompt;
  }
}

function deleteEmptyLogitBias(body: OpenAIRequestBody): void {
  const logitBias = body.logit_bias;
  if (logitBias && Object.keys(logitBias).length === 0) {
    delete body.logit_bias;
  }
}

function applyOpenAIPreParameterBodyPolicies(
  body: OpenAIRequestBody,
  options: OpenAIPrePolicyOptions = {},
): OpenAIRequestBody {
  deleteEmptyLogitBias(body);

  if (options.useCompletionTokens) {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
  }
  if ((options.generationSeed ?? 0) > 0) body.seed = options.generationSeed;
  if (options.responseJsonSchema !== undefined) {
    body.response_format = {
      type: "json_schema",
      json_schema: options.responseJsonSchema,
    };
  }
  if (options.prediction) {
    body.prediction = { type: "content", content: options.prediction };
  }
  if (options.aiModel === "openrouter") {
    applyOpenRouterBodyPolicies(body, options);
  }
  return body;
}

interface OpenAIPostPolicyOptions {
  deepSeekThinkingToggle?: boolean;
  deepSeekThinkingType?: string;
  deepSeekReasoningEffort?: string;
  toolDefinitions?: OpenAIToolDefinition[];
  reverseProxyOobaMode?: boolean;
  reverseProxyOobaArgs?: OobaChatCompletionRequestParams;
  removeLogitBiasForInlay?: boolean;
  multiGen?: boolean;
  hasTools?: boolean;
  genTime?: number;
}

function applyDeepSeekThinkingPolicy(
  body: OpenAIRequestBody,
  options: OpenAIPostPolicyOptions,
): void {
  if (options.deepSeekThinkingType === "enabled") {
    body.thinking = {
      type: "enabled",
      reasoning_effort: options.deepSeekReasoningEffort ?? "high",
    };
    delete body.temperature;
    delete body.top_p;
    delete body.frequency_penalty;
    delete body.presence_penalty;
    return;
  }
  body.thinking = { type: "disabled" };
}

type OobaArgValue =
  OobaChatCompletionRequestParams[keyof OobaChatCompletionRequestParams];

function applyOobaBodyArgs(
  body: OpenAIRequestBody,
  args: OobaChatCompletionRequestParams,
): void {
  const argsRecord: { [key: string]: OobaArgValue } = { ...args };
  for (const [key, value] of Object.entries(argsRecord)) {
    if (value !== undefined) body[key] = value;
  }
}

function applyOpenAIPostParameterBodyPolicies(
  body: OpenAIRequestBody,
  options: OpenAIPostPolicyOptions = {},
): { body: OpenAIRequestBody; error: string | null } {
  if (options.deepSeekThinkingToggle) {
    applyDeepSeekThinkingPolicy(body, options);
  }

  if (
    Array.isArray(options.toolDefinitions) &&
    options.toolDefinitions.length > 0
  ) {
    body.tools = options.toolDefinitions;
  }

  if (options.reverseProxyOobaMode && options.reverseProxyOobaArgs) {
    applyOobaBodyArgs(body, options.reverseProxyOobaArgs);
  }

  if (options.removeLogitBiasForInlay) delete body.logit_bias;
  if (options.multiGen) {
    if (options.hasTools) {
      return {
        body,
        error:
          "MultiGen mode cannot be used with tool calls. Please disable one of them.",
      };
    }

    body.n = options.genTime;
  }
  return { body, error: null };
}

const THINK_CLOSE_TAG = "</think>";
const THINK_OPEN_TAG = "<think>";
const THOUGHTS_WRAPPER = "<Thoughts>";

function readFirstChoice(data: unknown) {
  const parsed = openAIReasoningResponseSchema.safeParse(data);
  if (!parsed.success) return undefined;
  return parsed.data.choices?.[0];
}

function wrapThoughts(text: string, result: string): string {
  return `${THOUGHTS_WRAPPER}\n${text}\n</Thoughts>\n${result}`;
}

function extractDeepSeekReasoning(result: string): {
  reasoning: string;
  rest: string;
} {
  const thinkCloseIndex = result.lastIndexOf(THINK_CLOSE_TAG);
  if (thinkCloseIndex === -1) return { reasoning: "", rest: result };

  return {
    reasoning: result.slice(0, thinkCloseIndex),
    rest: result.slice(thinkCloseIndex + THINK_CLOSE_TAG.length),
  };
}

/**
 * Extracts `<think>...</think>` reasoning blocks when DeepSeek thinking output is enabled.
 * DeepSeek 추론 출력이 활성화된 경우 `<think>...</think>` 추론 블록을 추출함.
 */
function applyDeepSeekReasoningOutput(
  result: string,
  enabled: boolean | undefined,
  reasoningContentField: string | null | undefined,
): string {
  if (!enabled || reasoningContentField) return result;
  const extracted = extractDeepSeekReasoning(result);
  if (!extracted.reasoning) return extracted.rest;
  const reasoning = extracted.reasoning.replace(
    new RegExp(THINK_OPEN_TAG, "gms"),
    "",
  );
  return wrapThoughts(reasoning, extracted.rest);
}

/**
 * Wraps the result with optional reasoning content and OpenRouter reasoning blocks.
 * 선택적인 추론 콘텐츠와 OpenRouter 추론 블록으로 결과를 감쌈.
 */
function wrapReasoningFields(
  result: string,
  reasoningContentField: string | null | undefined,
  openRouterReasoning: string | null | undefined,
): string {
  let next = result;
  if (reasoningContentField && !next.startsWith(THOUGHTS_WRAPPER)) {
    next = wrapThoughts(reasoningContentField, next);
  }
  if (openRouterReasoning) next = wrapThoughts(openRouterReasoning, next);
  return next;
}

function formatOpenAIReasoningText(
  data: unknown,
  options?: { deepSeekThinkingOutput?: boolean },
): string {
  const choice = readFirstChoice(data);
  const message = choice?.message;
  const initialContent =
    typeof message?.content === "string" ? message.content : "";
  const reasoningContentField =
    choice?.reasoning_content ?? message?.reasoning_content;

  const withDeepSeek = applyDeepSeekReasoningOutput(
    initialContent,
    options?.deepSeekThinkingOutput,
    reasoningContentField,
  );
  return wrapReasoningFields(
    withDeepSeek,
    reasoningContentField,
    message?.reasoning,
  );
}

export {
  DEFAULT_OPENAI_CHAT_COMPLETIONS_URL,
  DEFAULT_OPENAI_RESPONSES_URL,
  DEFAULT_OPENAI_COMPLETIONS_URL,
  OPENAI_MODEL_ALIASES,
  applyOpenAIPostParameterBodyPolicies,
  applyOpenAIPreParameterBodyPolicies,
  appendOpenAIStreamingFragment,
  buildOpenAIRequestHeaders,
  collectOpenAIToolCalls,
  formatOpenAIReasoningText,
  mergeOpenAIStreamingToolCallDeltas,
  normalizeOpenAIProviderMessages,
  resolveOpenAIRequestEndpoint,
  resolveOpenAIRequestModel,
  shouldUseOpenAIFlexProcessing,
};