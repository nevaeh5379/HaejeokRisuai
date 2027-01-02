import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { LLMFlags, LLMFormat } from "src/ts/model/modellist";
import { resolveClaudeThinkingType } from "src/ts/model/types";
import { registerClaudeObserver } from "src/ts/gui/observer.svelte";
import { isNodeServer, isTauri } from "src/ts/core/platform";
import { replaceAsync, simplifySchema } from "src/ts/util/util";
import {
  DEFAULT_ANTHROPIC_MESSAGES_URL,
  prepareAnthropicConversation,
} from "@risuai/chat-core/anthropicProvider.ts";
import { decodeToolCall } from "../mcp/mcp";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";
import {
  applyAdditionalParameters,
  applyParameters,
  getAdditionalParameters,
} from "./shared";
import { readPresetFields } from "./openAI/shared";
import { requestClaudeHTTP } from "./anthropic/http";
import { requestClaudeBatch } from "./anthropic/batch";
import { executeAnthropicBedrock } from "./anthropic/bedrock";
import { mapAnthropicToolResponseContent } from "./anthropic/format";
import type {
  AnthropicMessage,
  AnthropicRequestBody,
  AnthropicToolResponseBlock,
  AnthropicToolUseBlock,
} from "./anthropic/types";

type ClaudeConfig = {
  claudeAPIKey: string;
  proxyKey: string;
  autofillRequestUrl: boolean;
  claude1HourCaching: boolean;
  usePlainFetch: boolean;
  claudeBatching: boolean;
  claudeRetrivalCaching: boolean;
  thinkingTypeSetting: "off" | "budget" | "adaptive";
  adaptiveThinkingEffort: string;
  jsonSchemaEnabled: boolean;
  jsonSchema: string;
};

type ClaudePresetConfig = Pick<
  ClaudeConfig,
  | "proxyKey"
  | "thinkingTypeSetting"
  | "adaptiveThinkingEffort"
  | "jsonSchemaEnabled"
  | "jsonSchema"
>;

type ClaudePresetSource = {
  proxyKey: string;
  thinkingType: "off" | "budget" | "adaptive";
  adaptiveThinkingEffort: string;
  jsonSchemaEnabled: boolean;
  jsonSchema: string;
} | null;

type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

async function loadClaudeSettings(sql: SqlStorage) {
  return await sql.setting.getMany([
    "claudeAPIKey",
    "autofillRequestUrl",
    "claude1HourCaching",
    "usePlainFetch",
    "claudeBatching",
    "claudeRetrivalCaching",
  ]);
}

function resolveClaudeSettings(
  settings: Awaited<ReturnType<typeof loadClaudeSettings>>,
): Pick<
  ClaudeConfig,
  | "claudeAPIKey"
  | "autofillRequestUrl"
  | "claude1HourCaching"
  | "usePlainFetch"
  | "claudeBatching"
  | "claudeRetrivalCaching"
> {
  return {
    claudeAPIKey: settings.claudeAPIKey ?? "",
    autofillRequestUrl: settings.autofillRequestUrl ?? true,
    claude1HourCaching: settings.claude1HourCaching ?? false,
    usePlainFetch: settings.usePlainFetch ?? false,
    claudeBatching: settings.claudeBatching ?? false,
    claudeRetrivalCaching: settings.claudeRetrivalCaching ?? false,
  };
}

function resolveClaudePresetConfig(
  preset: ClaudePresetSource,
): ClaudePresetConfig {
  if (!preset) {
    return {
      proxyKey: "",
      thinkingTypeSetting: "budget",
      adaptiveThinkingEffort: "high",
      jsonSchemaEnabled: false,
      jsonSchema: "",
    };
  }
  return {
    proxyKey: preset.proxyKey,
    thinkingTypeSetting: preset.thinkingType,
    adaptiveThinkingEffort: preset.adaptiveThinkingEffort,
    jsonSchemaEnabled: preset.jsonSchemaEnabled,
    jsonSchema: preset.jsonSchema,
  };
}

async function readClaudeConfig(): Promise<ClaudeConfig> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    loadClaudeSettings(sql),
    readPresetFields([
      "proxyKey",
      "thinkingType",
      "adaptiveThinkingEffort",
      "jsonSchemaEnabled",
      "jsonSchema",
    ]),
  ]);
  return {
    ...resolveClaudeSettings(settings),
    ...resolveClaudePresetConfig(preset),
  };
}

function resolveClaudeRequestUrl(
  arg: RequestDataArgumentExtended,
  autofillRequestUrl: boolean,
): string {
  let replacerURL = arg.customURL ?? DEFAULT_ANTHROPIC_MESSAGES_URL;
  if (arg.aiModel !== "reverse_proxy" || !autofillRequestUrl) {
    return replacerURL;
  }
  if (replacerURL.endsWith("v1")) replacerURL += "/messages";
  else if (replacerURL.endsWith("v1/")) replacerURL += "messages";
  else if (
    !(replacerURL.endsWith("messages") || replacerURL.endsWith("messages/"))
  ) {
    if (replacerURL.endsWith("/")) replacerURL += "v1/messages";
    else replacerURL += "/v1/messages";
  }
  return replacerURL;
}

type EmbeddedClaudeBlocks = {
  toolUse: AnthropicToolUseBlock;
  toolResponse: AnthropicToolResponseBlock;
};

async function decodeAnthropicToolCallBlocks(
  text: string,
): Promise<EmbeddedClaudeBlocks | null> {
  try {
    const parsed = await decodeToolCall(text);
    if (!parsed) return null;
    const toolUse: AnthropicToolUseBlock = {
      type: "tool_use",
      id: parsed.call.id,
      name: parsed.call.name,
      input:
        typeof parsed.call.arg === "object" ? parsed.call.arg : null,
    };
    const toolResponse: AnthropicToolResponseBlock = {
      type: "tool_result",
      tool_use_id: parsed.call.id,
      content: parsed.response.map(mapAnthropicToolResponseContent),
    };
    return { toolUse, toolResponse };
  } catch (error) {
    void error;
    return null;
  }
}

async function expandAnthropicChatToolCalls(
  chatList: AnthropicMessage[],
): Promise<void> {
  let j = 0;
  while (j < chatList.length) {
    const chat = chatList[j];
    if (typeof chat.content === "string") {
      j++;
      continue;
    }
    const contentBlocks = chat.content;
    let i = 0;
    while (i < contentBlocks.length) {
      const content = contentBlocks[i];
      i++;
      if (content.type !== "text") continue;
      content.text = await replaceAsync(
        content.text,
        /<tool_call>(.*?)<\/tool_call>/g,
        async (_match: string, p1: string) => {
          const blocks = await decodeAnthropicToolCallBlocks(p1);
          if (!blocks) return "";
          chatList.splice(j, 0, {
            role: "assistant",
            content: [blocks.toolUse],
          });
          chatList.splice(j + 1, 0, {
            role: "user",
            content: [blocks.toolResponse],
          });
          j += 2;
          return "";
        },
      );
    }
    j++;
  }
}

function selectFinalClaudeChat(
  chatList: AnthropicMessage[],
  aiModel: string,
): AnthropicMessage[] {
  if (aiModel !== "reverse_proxy") return chatList;
  return chatList.flatMap((message) => {
    const first = Array.isArray(message.content)
      ? message.content.at(0)
      : undefined;
    if (first && first.type === "text") {
      return [{ role: message.role, content: first.text }];
    }
    return [];
  });
}

async function buildClaudeBody(
  arg: RequestDataArgumentExtended,
  messages: AnthropicMessage[],
  systemPrompt: string,
): Promise<AnthropicRequestBody> {
  console.log(arg.modelInfo.parameters);
  const initialBody: AnthropicRequestBody = {
    model: arg.modelInfo.internalID,
    messages,
    system: systemPrompt.trim(),
    max_tokens: arg.maxTokens,
    stream: arg.useStreaming ?? false,
  };
  const parameterized = await applyParameters(
    initialBody,
    arg.modelInfo.parameters,
    {
      thinking_tokens: "thinking.budget_tokens",
    },
    arg.mode,
    {
      modelId: arg.modelInfo.id,
    },
  );
  return { ...initialBody, ...parameterized };
}

function applyDisabledClaudeThinking(
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
): void {
  if (arg.modelInfo.flags.includes(LLMFlags.claudeThinkingOnByDefault)) {
    body.thinking = { type: "disabled" };
  } else {
    delete body.thinking;
  }
}

function applyAdaptiveClaudeThinking(
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
  adaptiveThinkingEffort: string,
): void {
  delete body.thinking;
  body.thinking = { type: "adaptive", display: "summarized" };
  let effort = adaptiveThinkingEffort;
  if (
    effort === "xhigh" &&
    !arg.modelInfo.flags.includes(LLMFlags.claudeXHighEffort)
  ) {
    effort = "high";
  }
  body.output_config = { effort };
}

function applyBudgetClaudeThinking(body: AnthropicRequestBody): void {
  const budget = body.thinking?.budget_tokens;
  if (budget === 0 || budget === null) {
    delete body.thinking;
    return;
  }
  if (body.thinking && budget && budget > 0) {
    body.thinking.type = "enabled";
    body.thinking.display = "summarized";
  }
}

function applyClaudeThinking(
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
  thinkingTypeSetting: "off" | "budget" | "adaptive",
  adaptiveThinkingEffort: string,
): void {
  const thinkingType = resolveClaudeThinkingType(
    arg.modelInfo.flags,
    thinkingTypeSetting,
  );
  if (thinkingType === "off") {
    applyDisabledClaudeThinking(body, arg);
    return;
  }
  if (
    thinkingType === "adaptive" &&
    arg.modelInfo.flags.includes(LLMFlags.claudeAdaptiveThinking)
  ) {
    applyAdaptiveClaudeThinking(body, arg, adaptiveThinkingEffort);
    return;
  }
  applyBudgetClaudeThinking(body);
}

function buildClaudeHeaders(
  apiKey: string,
  config: ClaudeConfig,
  ollamaCloudAnthropic: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    accept: "application/json",
  };
  if (ollamaCloudAnthropic) {
    headers["Authorization"] = "Bearer " + apiKey;
    delete headers["x-api-key"];
  }
  if (config.usePlainFetch || (!isTauri && !isNodeServer)) {
    headers["anthropic-dangerous-direct-browser-access"] = "true";
  }
  return headers;
}

function applyClaudeTools(
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
): void {
  if (!arg.tools || arg.tools.length === 0) return;
  body.tools = arg.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: simplifySchema(tool.inputSchema),
  }));
}

function hasCustomAnthropicBeta(
  additionalParams: [string, string][],
): boolean {
  return additionalParams.some(
    ([key]) =>
      key.startsWith("header::") &&
      key.slice("header::".length).toLocaleLowerCase() === "anthropic-beta",
  );
}

function applyClaudeBetas(
  headers: Record<string, string>,
  body: AnthropicRequestBody,
  config: ClaudeConfig,
  hasCustomBeta: boolean,
): void {
  const betas: string[] = [];
  if (body.max_tokens > 8192) betas.push("output-128k-2025-02-19");
  if (config.claude1HourCaching) betas.push("extended-cache-ttl-2025-04-11");
  if (betas.length > 0 && !hasCustomBeta) {
    headers["anthropic-beta"] = betas.join(",");
  }
}

type ClaudePreparedState = {
  config: ClaudeConfig;
  aiModel: string;
  ollamaCloudAnthropic: boolean;
  replacerURL: string;
  apiKey: string;
  body: AnthropicRequestBody;
};

type PrepareClaudeResult =
  | { ok: true; state: ClaudePreparedState }
  | { ok: false; response: requestDataResponse };

async function prepareClaudeRequest(
  arg: RequestDataArgumentExtended,
): Promise<PrepareClaudeResult> {
  const config = await readClaudeConfig();
  const aiModel = arg.aiModel;
  const ollamaCloudAnthropic = aiModel === "ollama-cloud";
  const replacerURL = resolveClaudeRequestUrl(arg, config.autofillRequestUrl);
  const apiKey =
    arg.key ||
    (aiModel === "reverse_proxy" ? config.proxyKey : config.claudeAPIKey);

  const preparedConversation = prepareAnthropicConversation(arg.formated, {
    oneHourCaching: config.claude1HourCaching,
  });
  if (!preparedConversation.ok) {
    return {
      ok: false,
      response: { type: "fail", result: preparedConversation.error },
    };
  }
  const claudeChat: AnthropicMessage[] = preparedConversation.messages;
  const systemPrompt = preparedConversation.systemPrompt;
  await expandAnthropicChatToolCalls(claudeChat);
  const finalChat = selectFinalClaudeChat(claudeChat, aiModel);
  const body = await buildClaudeBody(arg, finalChat, systemPrompt);
  applyClaudeThinking(
    body,
    arg,
    config.thinkingTypeSetting,
    config.adaptiveThinkingEffort,
  );
  if (systemPrompt === "") delete body.system;

  return {
    ok: true,
    state: {
      config,
      aiModel,
      ollamaCloudAnthropic,
      replacerURL,
      apiKey,
      body,
    },
  };
}

type ClaudeHttpBranchOptions = {
  arg: RequestDataArgumentExtended;
  state: ClaudePreparedState;
  additionalParams: [string, string][];
  hasCustomBeta: boolean;
};

async function executeClaudeHttpBranch(
  options: ClaudeHttpBranchOptions,
): Promise<requestDataResponse> {
  const { arg, state, additionalParams, hasCustomBeta } = options;
  const {
    config,
    ollamaCloudAnthropic,
    replacerURL,
    apiKey,
    body,
  } = state;
  const headers = buildClaudeHeaders(apiKey, config, ollamaCloudAnthropic);
  applyClaudeTools(body, arg);
  const finalBody =
    additionalParams.length > 0
      ? applyAdditionalParameters(body, headers, additionalParams)
      : body;
  applyClaudeBetas(headers, finalBody, config, hasCustomBeta);

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: replacerURL,
        body: finalBody,
        headers,
      }),
    };
  }
  if (config.claudeBatching && !ollamaCloudAnthropic) {
    return await requestClaudeBatch(replacerURL, headers, finalBody, arg);
  }
  if (config.claudeRetrivalCaching) {
    registerClaudeObserver({
      url: replacerURL,
      body: finalBody,
      headers,
    });
  }
  return await requestClaudeHTTP(replacerURL, headers, finalBody, arg);
}

/**
 * Sends a Claude Messages request with caching, batching, Bedrock, and tool support.
 * 캐싱, 배치, Bedrock, 도구 지원을 포함한 Claude Messages 요청을 전송함.
 */
export async function requestClaude(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const prepared = await prepareClaudeRequest(arg);
  if (!prepared.ok) return prepared.response;
  const { state } = prepared;
  const bedrock = arg.modelInfo.format === LLMFormat.AWSBedrockClaude;
  const additionalParams = await getAdditionalParameters(state.aiModel);
  const hasCustomBeta = hasCustomAnthropicBeta(additionalParams);

  if (bedrock && state.aiModel !== "reverse_proxy") {
    return await executeAnthropicBedrock({
      body: state.body,
      arg,
      apiKey: state.apiKey,
      additionalParams,
      jsonSchemaEnabled: state.config.jsonSchemaEnabled,
      jsonSchema: state.config.jsonSchema,
    });
  }
  return await executeClaudeHttpBranch({
    arg,
    state,
    additionalParams,
    hasCustomBeta,
  });
}
