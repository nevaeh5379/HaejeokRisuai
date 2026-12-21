import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonObject, parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type {
  JsonRPC,
  MCPPrompt,
  MCPServerInfo,
  MCPTool,
  RPCToolCallContent,
} from "./mcplib";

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

function assignOptionalJson(
  target: { params?: JsonValue; result?: JsonValue },
  key: "params" | "result",
  raw: unknown,
): void {
  if (raw === undefined) return;
  if (raw === null) {
    target[key] = null;
    return;
  }
  const parsed = parseJsonValue(raw);
  if (parsed !== null) target[key] = parsed;
}

function parseRpcError(
  value: unknown,
): NonNullable<JsonRPC["error"]> | undefined {
  const errorObj = parseJsonObject(value);
  if (!errorObj) return undefined;
  const code = objectProperty(errorObj, "code");
  const message = objectProperty(errorObj, "message");
  if (typeof code !== "number" || typeof message !== "string") return undefined;
  const error: NonNullable<JsonRPC["error"]> = { code, message };
  const dataRaw = objectProperty(errorObj, "data");
  if (dataRaw === null) error.data = null;
  else if (dataRaw !== undefined) {
    const data = parseJsonValue(dataRaw);
    if (data !== null) error.data = data;
  }
  return error;
}

export function parseRpcMessage(value: unknown): JsonRPC | null {
  const obj = parseJsonObject(value);
  if (!obj) return null;
  if (objectProperty(obj, "jsonrpc") !== "2.0") return null;
  const rpc: JsonRPC = { jsonrpc: "2.0" };

  const id = objectProperty(obj, "id");
  if (typeof id === "string" || typeof id === "number") rpc.id = id;

  const method = objectProperty(obj, "method");
  if (typeof method === "string") rpc.method = method;

  assignOptionalJson(rpc, "params", objectProperty(obj, "params"));
  assignOptionalJson(rpc, "result", objectProperty(obj, "result"));
  const error = parseRpcError(objectProperty(obj, "error"));
  if (error) rpc.error = error;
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

function parseAnnotations(
  value: unknown,
): { present: boolean; value?: JsonValue } {
  if (value === undefined) return { present: false };
  if (value === null) return { present: true, value: null };
  const parsed = parseJsonValue(value);
  if (parsed === null) return { present: false };
  return { present: true, value: parsed };
}

export function parseTool(value: unknown): MCPTool | null {
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const name = objectProperty(obj, "name");
  if (typeof name !== "string") return null;
  const description = objectProperty(obj, "description");
  const inputSchema = parseJsonObject(objectProperty(obj, "inputSchema")) ?? {};
  const tool: MCPTool = {
    name,
    description: typeof description === "string" ? description : "",
    inputSchema,
  };
  const annotations = parseAnnotations(objectProperty(obj, "annotations"));
  if (annotations.present && annotations.value !== undefined) {
    tool.annotations = annotations.value;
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
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const name = objectProperty(obj, "name");
  if (typeof name !== "string") return null;
  const arg: { name: string; description?: string; required?: boolean } = {
    name,
  };
  const description = objectProperty(obj, "description");
  if (typeof description === "string") arg.description = description;
  const required = objectProperty(obj, "required");
  if (typeof required === "boolean") arg.required = required;
  return arg;
}

function parsePromptArguments(
  value: unknown,
): { name: string; description?: string; required?: boolean }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const args: { name: string; description?: string; required?: boolean }[] = [];
  for (const argValue of value) {
    const arg = parsePromptArgument(argValue);
    if (arg) args.push(arg);
  }
  return args;
}

function parsePrompt(value: unknown): MCPPrompt | null {
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const name = objectProperty(obj, "name");
  if (typeof name !== "string") return null;
  const prompt: MCPPrompt = { name };
  const description = objectProperty(obj, "description");
  if (typeof description === "string") prompt.description = description;
  const url = objectProperty(obj, "url");
  if (typeof url === "string") prompt.url = url;
  const args = parsePromptArguments(objectProperty(obj, "arguments"));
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
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const serverObj = parseJsonObject(objectProperty(obj, "serverInfo"));
  if (!serverObj) return null;
  const name = objectProperty(serverObj, "name");
  const version = objectProperty(serverObj, "version");
  if (typeof name !== "string" || typeof version !== "string") return null;
  const protocolVersion = objectProperty(obj, "protocolVersion");
  const capabilities =
    parseJsonObject(objectProperty(obj, "capabilities")) ?? {};
  const info: MCPServerInfo = {
    protocolVersion:
      typeof protocolVersion === "string" ? protocolVersion : "",
    capabilities,
    serverInfo: { name, version },
  };
  const instructions = objectProperty(obj, "instructions");
  if (typeof instructions === "string") info.instructions = instructions;
  return info;
}

function parseTextContent(
  obj: JsonObject,
): RPCToolCallContent | null {
  const text = objectProperty(obj, "text");
  if (typeof text !== "string") return null;
  return { type: "text", text };
}

function parseImageAudioContent(
  obj: JsonObject,
  type: "image" | "audio",
): RPCToolCallContent | null {
  const data = objectProperty(obj, "data");
  const mimeType = objectProperty(obj, "mimeType");
  if (typeof data !== "string" || typeof mimeType !== "string") return null;
  return { type, data, mimeType };
}

function parseResourceContent(
  obj: JsonObject,
): RPCToolCallContent | null {
  const resourceObj = parseJsonObject(objectProperty(obj, "resource"));
  if (!resourceObj) return null;
  const uri = objectProperty(resourceObj, "uri");
  const mimeType = objectProperty(resourceObj, "mimeType");
  const text = objectProperty(resourceObj, "text");
  if (
    typeof uri !== "string" ||
    typeof mimeType !== "string" ||
    typeof text !== "string"
  ) {
    return null;
  }
  return { type: "resource", resource: { uri, mimeType, text } };
}

function parseToolCallContent(
  item: unknown,
): RPCToolCallContent | null {
  const obj = parseJsonObject(item);
  if (!obj) return null;
  const type = objectProperty(obj, "type");
  if (type === "text") return parseTextContent(obj);
  if (type === "image" || type === "audio") {
    return parseImageAudioContent(obj, type);
  }
  if (type === "resource") return parseResourceContent(obj);
  return null;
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
