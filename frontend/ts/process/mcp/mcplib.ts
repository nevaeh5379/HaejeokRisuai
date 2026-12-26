import { v4 } from "uuid";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { fetchNative } from "../../core/globalApi.svelte";
import { parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import { z } from "zod";
import { performOAuthLogin } from "./mcpOAuth.ts";
import {
  parsePrompts,
  parseRpcFromText,
  parseRpcMessage,
  parseServerInfo,
  parseToolCallContents,
  parseTools,
} from "./mcpParsing.ts";

export type MCPPrompt = {
  name: string; // Unique identifier for the prompt
  description?: string; // Human-readable description
  arguments?: {
    // Optional list of arguments
    name: string; // Argument identifier
    description?: string; // Argument description
    required?: boolean; // Whether argument is required
  }[];
  url?: string;
};

export type MCPTool = {
  name: string;
  description: string;
  inputSchema: JsonObject; // JSON schema for input validation
  annotations?: JsonValue; // Annotations for the tool, can be used for documentation or metadata
  mcpURL?: string;
};

export type JsonRPC = {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: JsonValue;
  result?: JsonValue;
  error?: {
    code: number;
    message: string;
    data?: JsonValue;
  };
};

export type JsonPing = {
  jsonrpc: "2.0";
  id: string;
  method: "ping";
};

export type RPCRequestResult = {
  rpc: JsonRPC;
  http: {
    status: number;
    headers: Record<string, string>;
  };
};

export type SseEventDetail = {
  mcpClientObjectId: string;
  data: JsonRPC;
};

export type RPCToolCallTextContent = {
  type: "text";
  text: string;
};

export type RPCToolCallImageAudioContent = {
  type: "image" | "audio";
  data: string; // Base64 encoded image
  mimeType: string; // e.g. 'image/png', 'image/jpeg'
};

export type RPCToolCallContentResource = {
  type: "resource";
  resource: {
    uri: string;
    mimeType: string;
    text: string;
  };
};

export type RPCToolCallContent =
  | RPCToolCallTextContent
  | RPCToolCallImageAudioContent
  | RPCToolCallContentResource;

export abstract class MCPToolHandler {
  abstract getTools(): MCPTool[];
  abstract handle(
    toolName: string,
    args: unknown,
    context?: unknown,
  ): Promise<RPCToolCallContent[] | null>;
}

export type MCPServerInfo = {
  protocolVersion: string;
  capabilities: JsonObject;
  serverInfo: {
    name: string;
    version: string;
  };
  instructions?: string;
};

declare global {
  interface DocumentEventMap {
    "mcp-sse": CustomEvent<SseEventDetail>;
  }
}

type RequestOptions = {
  notifications?: boolean;
  initMethod?: "init" | "none";
  id?: string | number;
};

type HttpResponseContext = {
  body: JsonRPC;
  method: string;
  params?: JsonValue;
  options: RequestOptions;
  responsePromise: Promise<RPCRequestResult> | null;
  abortController: AbortController;
  initMethod: "init" | "none";
  httpStatus: number;
};

const sseEndpointResultSchema = z.object({
  endpoint: z.string().min(1),
});
const promptsListResultSchema = z.object({
  prompts: z.array(z.json()),
  nextCursor: z.string().optional().catch(undefined),
});
const toolsListResultSchema = z.object({
  tools: z.array(z.json()),
  nextCursor: z.string().optional().catch(undefined),
});
const toolCallResultSchema = z.object({
  content: z.array(z.json()).optional().catch(undefined),
});

function headersToRecord(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

function parseSseBlock(part: string): { eventName: string; data: string } {
  const lines = part.split("\n");
  let data = "";
  let eventName = "";
  for (const line of lines) {
    if (line.startsWith("data:")) {
      data += line.slice(5).replace(/^ /, "") + "\n";
    } else if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    }
  }
  return { eventName, data: data.trim() };
}

export class MCPClient {
  mcpClientObjectId: string = v4();
  sessionId: string | null = null;
  initialized: boolean = false;
  url: string;
  sseEndpoint: string | null = null;
  accessToken: string | null = null;
  sseResponses: Record<string, JsonRPC> = {};
  sseIdDone: Set<string | number> = new Set();
  protocolVersion: "2025-03-26" | "2024-11-05" = "2025-03-26";
  sses: {
    stream: ReadableStream<Uint8Array>;
    abortController?: AbortController;
  }[] = [];
  customTransport?: {
    send: (message: JsonRPC) => void | Promise<void>;
    addListener: (callback: (message: JsonRPC) => void | Promise<void>) => void;
    removeListener: (
      callback: (message: JsonRPC) => void | Promise<void>,
    ) => void;
  };
  onDestroy: (() => void) | null = null;
  serverInfo: MCPServerInfo = {
    protocolVersion: "2025-03-26",
    capabilities: {},
    serverInfo: { name: "", version: "" },
  };
  cached: {
    prompts?: MCPPrompt[];
    tools?: MCPTool[];
  } = {
    prompts: [],
    tools: [],
  };
  registerRefreshToken:
    | ((arg: {
        clientId: string;
        clientSecret: string;
        refreshToken: string;
        tokenUrl: string;
      }) => void)
    | null = null;

  getRefreshToken:
    | (() => Promise<{
        clientId: string;
        clientSecret: string;
        refreshToken: string;
        tokenUrl: string;
      }>)
    | null = null;

  constructor(
    url: string,
    arg: {
      accessToken?: string;
      debug?: boolean;
    } = {},
  ) {
    this.url = url;
    if (arg.accessToken) this.accessToken = arg.accessToken;
  }

  async connectSSE(
    stream: ReadableStream<Uint8Array>,
    abortController?: AbortController,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    this.sses.push({
      stream: stream,
      abortController: abortController,
    });

    for (;;) {
      const readResult = await reader.read();
      if (readResult.done) break;

      buffer += decoder.decode(readResult.value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r(?!$)/g, "\n");

      let delimiterIndex: number;
      while ((delimiterIndex = buffer.indexOf("\n\n")) !== -1) {
        const part = buffer.slice(0, delimiterIndex);
        buffer = buffer.slice(delimiterIndex + 2);
        await this.handleSseBlock(part);
      }
    }
  }

  private async handleSseBlock(part: string): Promise<void> {
    const { eventName, data } = parseSseBlock(part);
    if (!data) return;
    console.log("MCP SSE Data", { eventName, data });

    if (eventName === "endpoint") {
      const sseEventDetail: SseEventDetail = {
        mcpClientObjectId: this.mcpClientObjectId,
        data: {
          jsonrpc: "2.0",
          id: "connected",
          result: { endpoint: data },
        },
      };
      document.dispatchEvent(
        new CustomEvent("mcp-sse", { detail: sseEventDetail }),
      );
      return;
    }

    const jsonData = parseRpcFromText(data);
    if (!jsonData) return;
    const jsonDataId = jsonData.id;
    if (jsonDataId === undefined) return;
    if (this.sseIdDone.has(jsonDataId)) return;

    if (jsonData.method === "ping") {
      await this.request(
        "response",
        {},
        {
          notifications: true,
          initMethod: "none",
          id: jsonDataId,
        },
      );
      this.sseIdDone.add(jsonDataId);
      return;
    }

    const sseEventDetail: SseEventDetail = {
      mcpClientObjectId: this.mcpClientObjectId,
      data: jsonData,
    };
    document.dispatchEvent(
      new CustomEvent("mcp-sse", { detail: sseEventDetail }),
    );
    this.sseIdDone.add(jsonDataId);
  }

  private buildRequestBody(
    method: string,
    params: JsonValue | undefined,
    options: RequestOptions,
  ): JsonRPC {
    const body: JsonRPC =
      method === "response"
        ? {
            jsonrpc: "2.0",
            id: options.id ?? v4(),
            result: params,
          }
        : {
            jsonrpc: "2.0",
            id: options.id ?? v4(),
            method: method,
            params: params,
          };

    if (method !== "response") {
      if (options.notifications) {
        delete body.params;
        delete body.id;
      } else if (!params) delete body.params;
    }
    return body;
  }

  private sendCustomTransport(
    customTransport: NonNullable<MCPClient["customTransport"]>,
    body: JsonRPC,
  ): Promise<RPCRequestResult> {
    return new Promise<RPCRequestResult>((resolve) => {
      const func = (message: JsonRPC) => {
        if (message.id === body.id) {
          resolve({
            rpc: message,
            http: {
              status: 200,
              headers: {},
            },
          });
          customTransport.removeListener(func);
        }
      };
      Promise.resolve(customTransport.addListener(func))
        .then(() => customTransport.send(body))
        // TODO: handle send errors properly (e.g. timeout, reject with RPC error)
        .catch(() => undefined);
    });
  }

  private buildRequestHeaders(): Record<string, string> {
    const headers: Record<string, string> = !this.sseEndpoint
      ? {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        }
      : {
          "Content-Type": "application/json",
          Accept: "*/*",
        };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    if (this.accessToken) {
      headers["Authorization"] = `Bearer ${this.accessToken}`;
    }
    return headers;
  }

  private waitForSseRpc(
    id: string | number | undefined,
    status: number,
    headers: Record<string, string>,
  ): Promise<RPCRequestResult> {
    return new Promise<RPCRequestResult>((resolve) => {
      const sseListener = (event: CustomEvent<SseEventDetail>) => {
        if (event.detail.mcpClientObjectId !== this.mcpClientObjectId) {
          return;
        }
        const data = event.detail.data;
        if (data.id === id) {
          document.removeEventListener("mcp-sse", sseListener);
          resolve({
            rpc: data,
            http: {
              status: status,
              headers: headers,
            },
          });
        }
      };
      document.addEventListener("mcp-sse", sseListener);
    });
  }

  async request(
    method: string,
    params?: JsonValue,
    options: RequestOptions = {},
  ): Promise<RPCRequestResult> {
    const initMethod = options.initMethod || "none";
    const httpStatus = 500;
    const url = this.sseEndpoint ?? this.url;
    const body = this.buildRequestBody(method, params, options);

    const customTransport = this.customTransport;
    if (customTransport) {
      return this.sendCustomTransport(customTransport, body);
    }

    try {
      const abortController = new AbortController();
      const headers = this.buildRequestHeaders();
      const responsePromise =
        this.sseEndpoint && !options.notifications
          ? this.waitForSseRpc(body.id, 200, {})
          : null;
      const response = await fetchNative(url, {
        body: JSON.stringify(body),
        method: "POST",
        headers: headers,
        signal: abortController.signal,
      });
      return await this.handleFetchResponse(response, {
        body,
        method,
        params,
        options,
        responsePromise,
        abortController,
        initMethod,
        httpStatus,
      });
    } catch {
      return this.internalErrorResult(httpStatus, "");
    }
  }

  private internalErrorResult(
    status: number,
    id: string | number,
  ): RPCRequestResult {
    return {
      rpc: {
        jsonrpc: "2.0",
        id: id,
        error: {
          code: status,
          message: "Internal Error",
        },
      },
      http: {
        status: status,
        headers: {},
      },
    };
  }

  private async handleFetchResponse(
    response: Response,
    context: HttpResponseContext,
  ): Promise<RPCRequestResult> {
    const { body, method, params, options, responsePromise } = context;
    const headers = headersToRecord(response.headers);

    if (this.sseEndpoint && options.notifications) {
      return {
        rpc: {
          jsonrpc: "2.0",
          id: body.id,
          result: null,
        },
        http: { status: response.status, headers: headers },
      };
    }

    if (response.status > 299 && responsePromise) {
      this.dispatchSseError(response, method, params, body.id);
    }

    if (responsePromise) return responsePromise;

    if (this.isSessionRecovery(response)) {
      this.destroy();
      return this.request(method, params, options);
    }

    const contentType = response.headers.get("Content-Type") || "";
    if (contentType.includes("text/event-stream")) {
      return await this.handleEventStreamResponse(response, context, headers);
    }
    if (!contentType.includes("application/json")) {
      return this.invalidContentTypeResult(
        response.status,
        contentType,
        body.id,
        headers,
      );
    }
    return await this.handleJsonResponse(response, context, headers);
  }

  private dispatchSseError(
    response: Response,
    method: string,
    params: JsonValue | undefined,
    bodyId: string | number | undefined,
  ): void {
    const data: JsonObject = { method };
    if (params !== undefined) data.params = params;
    const details: SseEventDetail = {
      mcpClientObjectId: this.mcpClientObjectId,
      data: {
        jsonrpc: "2.0",
        id: bodyId,
        error: {
          code: response.status,
          message: response.statusText,
          data: data,
        },
      },
    };
    document.dispatchEvent(
      new CustomEvent("mcp-sse", { detail: details }),
    );
  }

  private isSessionRecovery(response: Response): boolean {
    if (this.sessionId && response.status === 404) return true;
    if (this.accessToken && response.status === 401) return true;
    return false;
  }

  private async handleEventStreamResponse(
    response: Response,
    context: HttpResponseContext,
    headers: Record<string, string>,
  ): Promise<RPCRequestResult> {
    if (!response.body) {
      throw new Error("MCP event-stream response has no body");
    }
    void this.connectSSE(response.body, context.abortController);
    return this.waitForSseRpc(context.body.id, response.status, headers);
  }

  private invalidContentTypeResult(
    status: number,
    contentType: string,
    id: string | number | undefined,
    headers: Record<string, string>,
  ): RPCRequestResult {
    return {
      rpc: {
        jsonrpc: "2.0",
        id: id,
        error: {
          code: -32603,
          message: "Invalid Content-Type",
          data: { contentType: contentType },
        },
      },
      http: {
        status: status,
        headers: headers,
      },
    };
  }

  private async handleJsonResponse(
    response: Response,
    context: HttpResponseContext,
    headers: Record<string, string>,
  ): Promise<RPCRequestResult> {
    if (
      response.headers.has("Mcp-Session-Id") &&
      context.initMethod !== "none"
    ) {
      this.sessionId = response.headers.get("Mcp-Session-Id");
    }
    const raw: unknown = await response.json();
    const rpc = parseRpcMessage(raw) ?? {
      jsonrpc: "2.0" as const,
      error: { code: -32603, message: "Invalid JSON-RPC response" },
    };
    return {
      rpc: rpc,
      http: {
        status: response.status,
        headers: headers,
      },
    };
  }

  async getCapabilities(): Promise<JsonObject> {
    await this.checkHandshake();
    return this.serverInfo.capabilities;
  }

  async loadPrompt(mcpPrompt: MCPPrompt) {
    await this.checkHandshake();
    return await this.request("prompts/get", {
      name: mcpPrompt.name,
    });
  }

  checkHandshake() {
    if (this.initialized) return this.serverInfo;
    return this.handshake();
  }

  private sendInitializeRequest(): Promise<RPCRequestResult> {
    return this.request(
      "initialize",
      {
        protocolVersion: this.protocolVersion,
        capabilities: {},
        clientInfo: {
          name: "RS-MCP-CLIENT",
          version: "1.0.0",
        },
      },
      {
        initMethod: "init",
      },
    );
  }

  private buildSseConnectionHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "text/event-stream",
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    if (this.accessToken) {
      headers["Authorization"] = `Bearer ${this.accessToken}`;
    }
    return headers;
  }

  private async initializeWithSseFallback(): Promise<RPCRequestResult> {
    console.warn("MCP: Streamed transport not supported, falling back to SSE");
    this.protocolVersion = "2024-11-05";
    const connection = await fetchNative(this.url, {
      method: "GET",
      headers: this.buildSseConnectionHeaders(),
    });

    if (connection.status !== 200) {
      throw new Error(
        `Failed to connect to MCP server: ${connection.status} ${connection.statusText}`,
      );
    }
    if (!connection.body) {
      throw new Error("MCP SSE connection response has no body");
    }
    void this.connectSSE(connection.body);

    const connectionResult = await this.waitForSseRpc(
      "connected",
      connection.status,
      headersToRecord(connection.headers),
    );
    const parsed = sseEndpointResultSchema.safeParse(connectionResult.rpc.result);
    if (!parsed.success) {
      throw new Error("Failed to get endpoint from MCP server");
    }

    const baseUrl = new URL(this.url).origin;
    this.sseEndpoint = `${baseUrl}${parsed.data.endpoint}`;
    return await this.sendInitializeRequest();
  }

  private applyHandshakeResult(value: unknown): MCPServerInfo | null {
    const info = parseServerInfo(value);
    if (!info) return null;
    this.serverInfo = info;
    return info;
  }

  async handshake(): Promise<MCPServerInfo> {
    console.log("MCP Handshake", this.url, this.mcpClientObjectId);
    this.protocolVersion = "2025-03-26"; //default to latest version
    let result = await this.sendInitializeRequest();
    if (result.http.status === 404) {
      result = await this.initializeWithSseFallback();
    }

    if (result.http.status === 401) {
      await this.oauthLogin();
      return this.handshake();
    }

    const info = this.applyHandshakeResult(result.rpc.result);
    if (!info) throw new Error("MCP Handshake Failed");

    await this.request("notifications/initialized", null, {
      notifications: true,
    });

    if (
      info.protocolVersion !== "2025-03-26" &&
      info.protocolVersion !== "2024-11-05"
    ) {
      console.warn(
        "MCP Server is using an unsupported protocol version",
        info.protocolVersion,
      );
    } else this.protocolVersion = info.protocolVersion;

    console.log(
      "MCP Handshake Successful",
      this.serverInfo,
      this.mcpClientObjectId,
    );
    this.initialized = true;
    return this.serverInfo;
  }

  async oauthLogin(): Promise<void> {
    await performOAuthLogin(this);
  }

  private async fetchPromptsPageLoop(): Promise<MCPPrompt[]> {
    const prompts: MCPPrompt[] = [];
    let cursor: string | null = null;
    for (;;) {
      const args: JsonObject = {};
      if (cursor) args.cursor = cursor;
      const response = await this.request("prompts/list", args);
      const parsed = promptsListResultSchema.safeParse(response.rpc.result);
      if (!parsed.success) break;
      const pagePrompts = parsePrompts(parsed.data.prompts);
      if (!pagePrompts) break;
      prompts.push(...pagePrompts);
      if (parsed.data.nextCursor) {
        cursor = parsed.data.nextCursor;
      } else break;
    }
    return prompts;
  }

  async getPromptList(): Promise<MCPPrompt[]> {
    await this.checkHandshake();
    if (!this.serverInfo.capabilities.prompts) return [];
    if (this.cached.prompts && this.cached.prompts.length > 0) {
      return this.cached.prompts;
    }
    const prompts = await this.fetchPromptsPageLoop();
    this.cached.prompts = prompts;
    return prompts;
  }

  private async fetchToolsPageLoop(): Promise<MCPTool[]> {
    const tools: MCPTool[] = [];
    let cursor: string | null = null;
    for (;;) {
      const args: JsonObject = {};
      if (cursor) args.cursor = cursor;
      const response = await this.request("tools/list", args);
      console.log("MCP Tools List Response", response);
      const parsed = toolsListResultSchema.safeParse(response.rpc.result);
      if (!parsed.success) break;
      const pageTools = parseTools(parsed.data.tools);
      if (!pageTools) break;
      tools.push(...pageTools);
      if (parsed.data.nextCursor) {
        cursor = parsed.data.nextCursor;
      } else break;
    }
    return tools;
  }

  async getToolList(): Promise<MCPTool[]> {
    await this.checkHandshake();
    if (!this.serverInfo.capabilities.tools) return [];
    if (this.cached.tools && this.cached.tools.length > 0) {
      return this.cached.tools;
    }
    const tools = await this.fetchToolsPageLoop();
    this.cached.tools = tools;
    return tools;
  }

  async callTool(
    toolName: string,
    args: unknown,
    context?: unknown,
  ): Promise<RPCToolCallContent[]> {
    void context;
    await this.checkHandshake();
    if (!this.serverInfo.capabilities.tools) {
      throw new Error("MCP Server does not support tools");
    }

    const response = await this.request("tools/call", {
      name: toolName,
      arguments: parseJsonValue(args) ?? null,
    });

    if (response.rpc.error) {
      return [
        {
          type: "text",
          text: `Error calling ${toolName}: ${JSON.stringify(response.rpc.error)}`,
        },
      ];
    }

    const parsed = toolCallResultSchema.safeParse(response.rpc.result);
    return parseToolCallContents(
      parsed.success ? parsed.data.content : undefined,
    );
  }

  destroy() {
    this.initialized = false;
    this.sessionId = null;
    this.accessToken = null;
    this.sseEndpoint = null;
    this.sseResponses = {};
    for (const sse of this.sses) sse.abortController?.abort();

    this.sseIdDone.clear();
    this.sses = [];
    this.onDestroy?.();
  }

  ping() {
    return this.request("ping");
  }
}
