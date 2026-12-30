import { z } from "zod";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { LLMFlags } from "src/ts/model/modellist";
import type { JsonValue } from "@risuai/protocol/json.ts";
import { DEFAULT_OPENAI_RESPONSES_URL } from "@risuai/chat-core/openAIProvider.ts";
import { simplifySchema } from "src/ts/util/util";
import { resolveNanoGPTTransportUrl } from "@risuai/chat-core/nanoGPTProvider.ts";

import { getOpenAIJSONSchema } from "../../templates/jsonSchema";
import { decodeToolCall } from "../../mcp/mcp";
import type { RequestDataArgumentExtended } from "../requestContracts";
import { resolveRequestParserContext } from "../requestContext";
import {
  getProviderModeOverride,
  resolveProviderRoleModelForMode,
  resolveProviderRoleSettingForMode,
} from "../providerRoleSettings";
import { applyParameters, isReasoningCapabilityParameter } from "../shared";
import type {
  OpenAIChatExtra,
  ResponseInputItem,
  ResponseItem,
  ResponseOutputItem,
} from "./types";
import { parseOpenAIChatExtras } from "./schemas";
import { readPresetFields } from "./shared";
import {
  addPromptCacheBreakpoint,
  getGPT56PromptCacheKey,
  isGPT56Model,
  responsesCacheableContentTypes,
} from "./promptCache";

export {
  appendResponsesToolOutputs,
  extractResponsesFunctionCalls,
  extractResponsesText,
  parseResponsesData,
  sanitizeResponsesContinuationItem,
  toExternalResponsesBody,
} from "./responsesContent";

export type ResponsesRequestBody = {
  model?: string;
  input?: JsonValue[];
  max_output_tokens?: number;
  tools?: JsonValue[];
  store?: boolean;
  stream?: boolean;
  prompt_cache_key?: string;
  text?: { format?: JsonValue; verbosity?: string };
  reasoning?: { effort?: string; summary?: string };
  __lastOutput?: JsonValue[];
};

export type ResponsesRequestOptions = {
  requestURL: string;
  body: ResponsesRequestBody;
  headers: Record<string, string>;
  arg: RequestDataArgumentExtended;
};

function responseTextContentToString(
  content: OpenAIChatExtra["content"],
): string {
  if (typeof content === "string") return content;
  return content
    .map((item) => (item.type === "text" ? item.text : ""))
    .join("\n");
}

async function decodeRememberedToolCallsForResponses(
  text: string,
): Promise<ResponseItem[]> {
  const items: ResponseItem[] = [];
  const segments = text.split(/(<tool_call>.*?<\/tool_call>)/gms);
  let currentContent = "";

  for (const segment of segments) {
    const toolCallMatch = segment.match(/<tool_call>(.*?)<\/tool_call>/s);
    if (!toolCallMatch) {
      currentContent += segment;
      continue;
    }

    if (currentContent.trim()) {
      items.push({
        content: [
          { type: "output_text", text: currentContent, annotations: [] },
        ],
        role: "assistant",
        status: "completed",
        type: "message",
      });
      currentContent = "";
    }

    const decoded = await decodeToolCall(toolCallMatch[1]);
    if (decoded) {
      items.push({
        type: "function_call",
        call_id: decoded.call.id,
        name: decoded.call.name,
        arguments:
          typeof decoded.call.arg === "string"
            ? decoded.call.arg
            : JSON.stringify(decoded.call.arg),
        status: "completed",
      });
      items.push({
        type: "function_call_output",
        call_id: decoded.call.id,
        output: decoded.response
          .filter((m) => m.type === "text")
          .map((m) => m.text)
          .join("\n"),
      });
    }
  }

  if (currentContent.trim()) {
    items.push({
      content: [{ type: "output_text", text: currentContent, annotations: [] }],
      role: "assistant",
      status: "completed",
      type: "message",
    });
  }

  return items;
}

type BuildInputContext = {
  items: ResponseItem[];
  developerRole: boolean;
  newOAIHandle: boolean;
  visionQuality: "high" | "low" | "auto";
  supportsExplicitPromptCaching: boolean;
};

function normalizeVisionQuality(value: string): "high" | "low" | "auto" {
  if (value === "high" || value === "auto") return value;
  return "low";
}

function appendToolResult(
  context: BuildInputContext,
  content: OpenAIChatExtra,
): void {
  context.items.push({
    type: "function_call_output",
    call_id: content.tool_call_id ?? "",
    output: responseTextContentToString(content.content),
  });
}

async function appendAssistantItem(
  context: BuildInputContext,
  content: OpenAIChatExtra,
): Promise<void> {
  if (
    typeof content.content === "string" &&
    content.content.includes("<tool_call>")
  ) {
    context.items.push(
      ...(await decodeRememberedToolCallsForResponses(content.content)),
    );
    return;
  }

  const text = responseTextContentToString(content.content);
  const item: ResponseOutputItem = {
    content: text
      ? [{ type: "output_text", text, annotations: [] }]
      : [],
    role: "assistant",
    status: "completed",
    type: "message",
  };
  context.items.push(item);
  for (const toolCall of content.tool_calls ?? []) {
    context.items.push({
      type: "function_call",
      call_id: toolCall.id,
      name: toolCall.function.name,
      arguments: toolCall.function.arguments,
      status: "completed",
    });
  }
}

function resolveInputRole(
  role: OpenAIChatExtra["role"],
  developerRole: boolean,
): ResponseInputItem["role"] | null {
  if (role === "system") return developerRole ? "developer" : "system";
  if (role === "user" || role === "developer") return role;
  return null;
}

function appendMultimodalContent(
  item: ResponseInputItem,
  content: OpenAIChatExtra,
  visionQuality: "high" | "low" | "auto",
): void {
  for (const multimodal of content.multimodals ?? []) {
    if (multimodal.type === "image") {
      item.content.push({
        type: "input_image",
        detail: visionQuality,
        image_url: multimodal.base64,
      });
    } else {
      item.content.push({
        type: "input_file",
        file_data: multimodal.base64,
      });
    }
  }
}

function appendUserContent(
  context: BuildInputContext,
  content: OpenAIChatExtra,
): void {
  const role = resolveInputRole(content.role, context.developerRole);
  if (!role) return;
  const item: ResponseInputItem = { content: [], role };
  const text = responseTextContentToString(content.content);
  if (text || context.newOAIHandle === false) {
    item.content.push({ type: "input_text", text });
  }
  appendMultimodalContent(item, content, context.visionQuality);
  if (item.content.length > 0) {
    if (content.cachePoint && context.supportsExplicitPromptCaching) {
      item.content = addPromptCacheBreakpoint(
        item.content,
        responsesCacheableContentTypes,
      );
    }
    context.items.push(item);
  }
}

async function buildResponseInputItems(
  arg: RequestDataArgumentExtended,
  requestModel: string,
): Promise<ResponseItem[]> {
  const context: BuildInputContext = {
    items: [],
    developerRole: arg.modelInfo.flags.includes(LLMFlags.DeveloperRole),
    newOAIHandle: true,
    visionQuality: "low",
    supportsExplicitPromptCaching: isGPT56Model(requestModel),
  };
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "newOAIHandle",
    "gptVisionQuality",
  ]);
  context.newOAIHandle = settings.newOAIHandle ?? true;
  context.visionQuality = normalizeVisionQuality(
    settings.gptVisionQuality ?? "low",
  );

  for (const content of parseOpenAIChatExtras(arg.formated)) {
    switch (content.role) {
      case "function":
        break;
      case "tool":
        appendToolResult(context, content);
        break;
      case "assistant":
        await appendAssistantItem(context, content);
        break;
      case "user":
      case "developer":
      case "system":
        appendUserContent(context, content);
        break;
    }
  }
  return context.items;
}

function resolveSubscription(
  settings: { nanogptUseSubscriptionEndpoint?: boolean; nanogptSubUseSubscriptionEndpoint?: boolean },
  modeOverride: { nanogptUseSubscriptionEndpoint?: boolean } | undefined,
  arg: RequestDataArgumentExtended,
): boolean {
  const useSubscription = settings.nanogptUseSubscriptionEndpoint ?? false;
  const subUseSubscription =
    settings.nanogptSubUseSubscriptionEndpoint ?? useSubscription;
  return resolveProviderRoleSettingForMode(
    useSubscription,
    subUseSubscription,
    arg.mode,
    modeOverride?.nanogptUseSubscriptionEndpoint,
  );
}

function autofillParsedResponsesUrl(requestURL: string): string | null {
  let url: URL;
  try {
    url = new URL(requestURL);
  } catch {
    return null;
  }
  const pathSegments = url.pathname.split("/").filter(Boolean);
  const lastSegment = pathSegments[pathSegments.length - 1] ?? "";
  const hasApiVersion = url.searchParams.has("api-version");
  if (hasApiVersion && url.pathname.includes("/responses")) return requestURL;
  if (lastSegment === "responses") return requestURL;
  if (lastSegment === "v1") {
    url.pathname = url.pathname.replace(/\/?$/, "/responses");
  } else {
    url.pathname = url.pathname.replace(/\/?$/, "/v1/responses");
  }
  return url.toString();
}

function autofillResponsesUrlFallback(requestURL: string): string {
  const parts = requestURL.split("?", 2);
  const baseURL = parts[0];
  const query = parts.at(1);
  let nextURL = baseURL;
  const pathSegments = nextURL.split("/").filter(Boolean);
  const lastSegment = pathSegments[pathSegments.length - 1] ?? "";
  const hasApiVersion = query?.includes("api-version=");
  if (hasApiVersion && nextURL.includes("/responses")) return requestURL;
  if (lastSegment === "responses") return requestURL;
  if (lastSegment === "v1") {
    nextURL += nextURL.endsWith("/") ? "responses" : "/responses";
  } else {
    nextURL += nextURL.endsWith("/") ? "v1/responses" : "/v1/responses";
  }
  return query ? `${nextURL}?${query}` : nextURL;
}

function autofillResponsesUrl(requestURL: string): string {
  return (
    autofillParsedResponsesUrl(requestURL) ??
    autofillResponsesUrlFallback(requestURL)
  );
}

function resolveResponsesBaseUrl(
  arg: RequestDataArgumentExtended,
  useSubscription: boolean,
): string {
  if (arg.aiModel === "nanogpt") {
    return (
      resolveNanoGPTTransportUrl("responses", useSubscription) ??
      DEFAULT_OPENAI_RESPONSES_URL
    );
  }
  return arg.customURL ?? DEFAULT_OPENAI_RESPONSES_URL;
}

function stripRisuPrefix(requestURL: string): {
  requestURL: string;
  risuIdentify: boolean;
} {
  if (!requestURL.startsWith("risu::")) {
    return { requestURL, risuIdentify: false };
  }
  return {
    requestURL: requestURL.replace("risu::", ""),
    risuIdentify: true,
  };
}

export async function getResponsesRequestURL(
  arg: RequestDataArgumentExtended,
): Promise<{ requestURL: string; risuIdentify: boolean }> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
      "nanogptUseSubscriptionEndpoint",
      "nanogptSubUseSubscriptionEndpoint",
      "autofillRequestUrl",
    ]),
    readPresetFields(
      ["seperateModelsForAxModels", "providerModelOverrides"],
      sql,
    ),
  ]);
  const modeOverride = getProviderModeOverride(
    preset?.seperateModelsForAxModels ?? false,
    preset?.providerModelOverrides,
    arg.mode,
  );
  const useSubscription = resolveSubscription(settings, modeOverride, arg);
  let requestURL =
    arg.modelInfo.endpoint ??
    resolveResponsesBaseUrl(arg, useSubscription);
  const stripped = stripRisuPrefix(requestURL);
  requestURL = stripped.requestURL;
  if (arg.aiModel === "reverse_proxy" && (settings.autofillRequestUrl ?? true)) {
    requestURL = autofillResponsesUrl(requestURL);
  }
  return { requestURL, risuIdentify: stripped.risuIdentify };
}

function selectDefaultResponsesKey(
  aiModel: string,
  arg: RequestDataArgumentExtended,
  settings: {
    nanogptKey?: string;
    openAIKey?: string;
  },
  preset: { proxyKey?: string } | null,
): string {
  if (arg.key) return arg.key;
  if (aiModel === "nanogpt") return settings.nanogptKey ?? "";
  if (aiModel === "reverse_proxy") return preset?.proxyKey ?? "";
  return settings.openAIKey ?? "";
}

function shouldSendNanoGPTProviderHeader(
  aiModel: string,
  provider: string,
  useSubscription: boolean,
): boolean {
  return aiModel === "nanogpt" && Boolean(provider) && !useSubscription;
}

function applyKeyIdentifierHeader(
  headers: Record<string, string>,
  arg: RequestDataArgumentExtended,
  settings: { OaiCompAPIKeys?: Record<string, string> },
): void {
  const keyIdentifier = arg.modelInfo.keyIdentifier;
  if (!keyIdentifier) return;
  const apiKeys = settings.OaiCompAPIKeys ?? {};
  headers["Authorization"] = "Bearer " + (apiKeys[keyIdentifier] ?? "");
}

function applyNanoGPTProviderHeader(
  headers: Record<string, string>,
  arg: RequestDataArgumentExtended,
  settings: {
    nanogptProvider?: string;
    nanogptSubProvider?: string;
    nanogptUseSubscriptionEndpoint?: boolean;
    nanogptSubUseSubscriptionEndpoint?: boolean;
  },
  modeOverride: { nanogptProvider?: string; nanogptUseSubscriptionEndpoint?: boolean } | undefined,
): void {
  const aiModel = arg.aiModel;
  const provider = resolveProviderRoleSettingForMode(
    settings.nanogptProvider ?? "",
    settings.nanogptSubProvider ?? settings.nanogptProvider ?? "",
    arg.mode,
    modeOverride?.nanogptProvider,
  );
  const useSubscription = resolveSubscription(settings, modeOverride, arg);
  if (shouldSendNanoGPTProviderHeader(aiModel, provider, useSubscription)) {
    headers["X-Provider"] = provider;
  }
}

export async function buildResponsesHeaders(
  arg: RequestDataArgumentExtended,
  risuIdentify: boolean,
): Promise<Record<string, string>> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
      "nanogptKey",
      "openAIKey",
      "OaiCompAPIKeys",
      "nanogptProvider",
      "nanogptSubProvider",
      "nanogptUseSubscriptionEndpoint",
      "nanogptSubUseSubscriptionEndpoint",
    ]),
    readPresetFields(
      ["seperateModelsForAxModels", "providerModelOverrides", "proxyKey"],
      sql,
    ),
  ]);
  const aiModel = arg.aiModel;
  const modeOverride = getProviderModeOverride(
    preset?.seperateModelsForAxModels ?? false,
    preset?.providerModelOverrides,
    arg.mode,
  );
  const headers: Record<string, string> = {
    Authorization:
      "Bearer " + selectDefaultResponsesKey(aiModel, arg, settings, preset),
    "Content-Type": "application/json",
  };
  applyKeyIdentifierHeader(headers, arg, settings);
  if (risuIdentify) headers["X-Proxy-Risu"] = "RisuAI";
  applyNanoGPTProviderHeader(headers, arg, settings, modeOverride);
  return headers;
}

async function resolveNanoGPTRequestModel(
  arg: RequestDataArgumentExtended,
): Promise<string> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["nanogptRequestModel", "nanogptSubRequestModel"]),
    readPresetFields(
      ["seperateModelsForAxModels", "providerModelOverrides"],
      sql,
    ),
  ]);
  const modeOverride = getProviderModeOverride(
    preset?.seperateModelsForAxModels ?? false,
    preset?.providerModelOverrides,
    arg.mode,
  );
  const requestModel = settings.nanogptRequestModel ?? "";
  const subRequestModel = settings.nanogptSubRequestModel ?? requestModel;
  return (
    resolveProviderRoleModelForMode(
      requestModel,
      subRequestModel,
      arg.mode,
      modeOverride?.nanogptRequestModel,
    ) ||
    arg.modelInfo.internalID ||
    arg.aiModel
  );
}

export async function getResponsesRequestModel(
  arg: RequestDataArgumentExtended,
): Promise<string> {
  if (arg.aiModel === "nanogpt") return await resolveNanoGPTRequestModel(arg);
  return arg.modelInfo.internalID || arg.aiModel || "gpt-4.1";
}

type ResponsesToolDraft = {
  type: "function";
  name: string;
  description: string;
  parameters: JsonValue;
};

function buildResponsesTools(arg: RequestDataArgumentExtended): JsonValue[] {
  const tools: JsonValue[] = [];
  if (arg.tools && arg.tools.length > 0) {
    for (const tool of arg.tools) {
      const draft: ResponsesToolDraft = {
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: z.json().parse(simplifySchema(tool.inputSchema)),
      };
      tools.push(draft);
    }
  }
  return tools;
}

async function applyResponsesBodyOptions(
  body: ResponsesRequestBody,
  arg: RequestDataArgumentExtended,
  preset: {
    modelTools?: PresetFields["modelTools"];
    jsonSchemaEnabled?: PresetFields["jsonSchemaEnabled"];
  } | null,
): Promise<void> {
  if (arg.modelInfo.parameters.includes("reasoning_effort")) {
    body.reasoning ??= {};
    body.reasoning.summary ??= "auto";
  }
  if (arg.aiModel === "ollama-cloud") delete body.store;
  if ((preset?.jsonSchemaEnabled ?? false) || arg.schema) {
    body.text ??= {};
    await getOpenAIJSONSchema(
      arg.schema,
      await resolveRequestParserContext(arg),
    );
    body.text.format = { type: "json_schema" };
  }
}

export async function buildResponsesBody(
  arg: RequestDataArgumentExtended,
): Promise<ResponsesRequestBody> {
  const sql = await getSqlStorage();
  const preset = await readPresetFields(
    ["modelTools", "jsonSchemaEnabled"],
    sql,
  );
  const tools = buildResponsesTools(arg);
  if ((preset?.modelTools ?? []).includes("search")) {
    tools.push({ type: "web_search_preview" });
  }

  const responseParameters = arg.modelInfo.parameters.filter(
    (parameter) =>
      ["temperature", "top_p", "reasoning_effort", "verbosity"].includes(
        parameter,
      ) || isReasoningCapabilityParameter(parameter),
  );
  const requestModel = await getResponsesRequestModel(arg);
  const inputItems = await buildResponseInputItems(arg, requestModel);
  const promptCacheKey = getGPT56PromptCacheKey(
    requestModel,
    inputItems,
    arg.chatSessionId ?? arg.triggerTarget?.chatId ?? arg.chatId,
  );
  const initialBody: ResponsesRequestBody = {
    model: requestModel,
    input: inputItems,
    max_output_tokens: arg.maxTokens,
    tools,
    store: false,
    ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
  };
  const parameterized = await applyParametersForResponses(
    initialBody,
    responseParameters,
    arg,
  );
  const body: ResponsesRequestBody = { ...initialBody, ...parameterized };
  if (!body.tools || body.tools.length === 0) delete body.tools;
  await applyResponsesBodyOptions(body, arg, preset);
  return body;
}

async function applyParametersForResponses(
  body: ResponsesRequestBody,
  responseParameters: RequestDataArgumentExtended["modelInfo"]["parameters"],
  arg: RequestDataArgumentExtended,
): Promise<ResponsesRequestBody> {
  const parameterized = await applyParameters(
    body,
    responseParameters,
    {
      reasoning_effort: "reasoning.effort",
      verbosity: "text.verbosity",
    },
    arg.mode,
    { modelId: arg.modelInfo.id },
  );
  return { ...body, ...parameterized };
}

