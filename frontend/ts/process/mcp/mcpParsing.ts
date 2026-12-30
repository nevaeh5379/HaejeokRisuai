import { z } from "zod";
import type { JsonRPC } from "./mcplib";
import {
  mcpPromptSchema,
  mcpServerInfoSchema,
  mcpToolSchema,
  rpcToolCallContentSchema,
  type MCPPrompt,
  type MCPServerInfo,
  type MCPTool,
  type RPCToolCallContent,
} from "./mcpSchemas.ts";

const rpcErrorSchema = z.strictObject({
  code: z.number(),
  message: z.string(),
  data: z.unknown().optional(),
});

const rpcMessageSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).nullish(),
  method: z.string().nullish(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: rpcErrorSchema.nullish(),
});

const stdioStringValueSchema = z
  .union([z.string(), z.number(), z.boolean()])
  .transform((value) => String(value));

const stdioMcpConfigSchema = z.strictObject({
  url: z.string().optional(),
  command: z.string().optional(),
  args: z
    .union([z.array(stdioStringValueSchema), stdioStringValueSchema])
    .optional(),
  env: z.record(z.string(), stdioStringValueSchema).optional(),
});

type StdioMcpConfig = z.infer<typeof stdioMcpConfigSchema>;

export function parseJsonTextObject(text: string): StdioMcpConfig | null {
  try {
    const raw: unknown = JSON.parse(text);
    const parsed = stdioMcpConfigSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function buildRpcError(
  value: z.infer<typeof rpcErrorSchema> | null | undefined,
): JsonRPC["error"] | undefined {
  if (value === undefined || value === null) return undefined;
  const error: NonNullable<JsonRPC["error"]> = {
    code: value.code,
    message: value.message,
  };
  if (value.data !== undefined) error.data = value.data;
  return error;
}

export function parseRpcMessage(value: unknown): JsonRPC | null {
  const parsed = rpcMessageSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  const rpc: JsonRPC = { jsonrpc: "2.0" };
  const id = data.id ?? undefined;
  if (id !== undefined) rpc.id = id;
  const method = data.method ?? undefined;
  if (method !== undefined) rpc.method = method;
  if (data.params !== undefined) rpc.params = data.params;
  if (data.result !== undefined) rpc.result = data.result;
  const error = buildRpcError(data.error);
  if (error !== undefined) rpc.error = error;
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
  const parsed = mcpToolSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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

function parsePrompt(value: unknown): MCPPrompt | null {
  const parsed = mcpPromptSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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
  const parsed = mcpServerInfoSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseToolCallContent(
  item: unknown,
): RPCToolCallContent | null {
  const parsed = rpcToolCallContentSchema.safeParse(item);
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
