import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonObject, parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import { z } from "zod";
import type {
  JsonRPC,
  MCPPrompt,
  MCPServerInfo,
  MCPTool,
  RPCToolCallContent,
} from "./mcplib";

const rpcErrorSchema = z.object({
  code: z.number(),
  message: z.string(),
  data: z.json().optional().catch(undefined),
});

const rpcMessageSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional().catch(undefined),
  method: z.string().optional().catch(undefined),
  params: z.json().optional().catch(undefined),
  result: z.json().optional().catch(undefined),
  error: rpcErrorSchema.optional().catch(undefined),
});

const toolSchema = z.object({
  name: z.string(),
  description: z.string().optional().catch(undefined),
  inputSchema: z.unknown().optional(),
  annotations: z.json().optional().catch(undefined),
});

const promptArgumentSchema = z.object({
  name: z.string(),
  description: z.string().optional().catch(undefined),
  required: z.boolean().optional().catch(undefined),
});

const promptSchema = z.object({
  name: z.string(),
  description: z.string().optional().catch(undefined),
  url: z.string().optional().catch(undefined),
  arguments: z.array(z.json()).optional().catch(undefined),
});

const serverInfoSchema = z.object({
  protocolVersion: z.string().optional().catch(undefined),
  capabilities: z.unknown().optional(),
  serverInfo: z.object({
    name: z.string(),
    version: z.string(),
  }),
  instructions: z.string().optional().catch(undefined),
});

const textContentSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});

const imageAudioContentSchema = z.object({
  type: z.enum(["image", "audio"]),
  data: z.string(),
  mimeType: z.string(),
});

const resourceContentSchema = z.object({
  type: z.literal("resource"),
  resource: z.object({
    uri: z.string(),
    mimeType: z.string(),
    text: z.string(),
  }),
});

const toolCallContentSchema = z.discriminatedUnion("type", [
  textContentSchema,
  imageAudioContentSchema,
  resourceContentSchema,
]);

export function parseJsonTextValue(text: string): JsonValue | null {
  try {
    const raw: unknown = JSON.parse(text);
    return parseJsonValue(raw);
  } catch {
    return null;
  }
}

export function parseJsonTextObject(text: string): JsonObject | null {
  try {
    const raw: unknown = JSON.parse(text);
    return parseJsonObject(raw);
  } catch {
    return null;
  }
}

export function parseRpcMessage(value: unknown): JsonRPC | null {
  const parsed = rpcMessageSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  const rpc: JsonRPC = { jsonrpc: "2.0" };
  if (data.id !== undefined) rpc.id = data.id;
  if (data.method !== undefined) rpc.method = data.method;
  if (data.params !== undefined) rpc.params = data.params;
  if (data.result !== undefined) rpc.result = data.result;
  if (data.error) {
    const error: NonNullable<JsonRPC["error"]> = {
      code: data.error.code,
      message: data.error.message,
    };
    if (data.error.data !== undefined) error.data = data.error.data;
    rpc.error = error;
  }
  return rpc;
}

export function parseRpcFromText(text: string): JsonRPC | null {
  try {
    const raw: unknown = JSON.parse(text);
    return parseRpcMessage(raw);
  } catch {
    return null;
  }
}

export function parseTool(value: unknown): MCPTool | null {
  const parsed = toolSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  const tool: MCPTool = {
    name: data.name,
    description: data.description ?? "",
    inputSchema: parseJsonObject(data.inputSchema) ?? {},
  };
  if (data.annotations !== undefined) {
    tool.annotations = data.annotations;
  }
  return tool;
}

export function parseTools(value: unknown): MCPTool[] | null {
  if (!Array.isArray(value)) return null;
  const tools: MCPTool[] = [];
  for (const item of value) {
    const tool = parseTool(item);
    if (tool) tools.push(tool);
  }
  return tools;
}

function parsePromptArgument(
  value: unknown,
): { name: string; description?: string; required?: boolean } | null {
  const parsed = promptArgumentSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  const arg: { name: string; description?: string; required?: boolean } = {
    name: data.name,
  };
  if (data.description !== undefined) arg.description = data.description;
  if (data.required !== undefined) arg.required = data.required;
  return arg;
}

function parsePromptArguments(
  value: JsonValue[] | undefined,
): { name: string; description?: string; required?: boolean }[] | undefined {
  if (!value) return undefined;
  const args: { name: string; description?: string; required?: boolean }[] = [];
  for (const argValue of value) {
    const arg = parsePromptArgument(argValue);
    if (arg) args.push(arg);
  }
  return args;
}

function parsePrompt(value: unknown): MCPPrompt | null {
  const parsed = promptSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  const prompt: MCPPrompt = { name: data.name };
  if (data.description !== undefined) prompt.description = data.description;
  if (data.url !== undefined) prompt.url = data.url;
  const args = parsePromptArguments(data.arguments);
  if (args) prompt.arguments = args;
  return prompt;
}

export function parsePrompts(value: unknown): MCPPrompt[] | null {
  if (!Array.isArray(value)) return null;
  const prompts: MCPPrompt[] = [];
  for (const item of value) {
    const prompt = parsePrompt(item);
    if (prompt) prompts.push(prompt);
  }
  return prompts;
}

export function parseServerInfo(value: unknown): MCPServerInfo | null {
  const parsed = serverInfoSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  const info: MCPServerInfo = {
    protocolVersion: data.protocolVersion ?? "",
    capabilities: parseJsonObject(data.capabilities) ?? {},
    serverInfo: data.serverInfo,
  };
  if (data.instructions !== undefined) info.instructions = data.instructions;
  return info;
}

function parseToolCallContent(
  item: unknown,
): RPCToolCallContent | null {
  const parsed = toolCallContentSchema.safeParse(item);
  return parsed.success ? parsed.data : null;
}

export function parseToolCallContents(
  value: unknown,
): RPCToolCallContent[] {
  if (!Array.isArray(value)) return [];
  const contents: RPCToolCallContent[] = [];
  for (const item of value) {
    const content = parseToolCallContent(item);
    if (content) contents.push(content);
  }
  return contents;
}
