import type { JsonRpcPayload } from "./mcpParsing.ts";
import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";

export const registeredCustomPluginMCPs: Map<string, CustomPluginMCPClient> =
  new Map();

export class CustomPluginMCPClient extends MCPClientLike {
  #getToolList: () => Promise<MCPTool[]>;
  #callTool: (
    toolName: string,
    content: JsonRpcPayload | undefined,
  ) => Promise<RPCToolCallContent[]>;
  constructor(arg: {
    identifier: string;
    name: string;
    version: string;
    description: string;
    getToolList: () => Promise<MCPTool[]>;
    callTool: (
      toolName: string,
      content: JsonRpcPayload | undefined,
    ) => Promise<RPCToolCallContent[]>;
  }) {
    super(arg.identifier);
    this.serverInfo.serverInfo.name = arg.name;
    this.serverInfo.serverInfo.version = arg.version;
    this.serverInfo.instructions = arg.description;
    this.#getToolList = arg.getToolList;
    this.#callTool = arg.callTool;
  }

  async getToolList() {
    return await this.#getToolList();
  }

  async callTool(toolName: string, args: JsonRpcPayload | undefined) {
    return await this.#callTool(toolName, args);
  }
}

export function registerMCPModule(
  arg: {
    identifier: string;
    name: string;
    version: string;
    description: string;
  },
  getToolList: () => Promise<MCPTool[]>,
  callTool: (
    toolName: string,
    content: JsonRpcPayload | undefined,
  ) => Promise<RPCToolCallContent[]>,
): Promise<void> {
  if (!arg.identifier.startsWith("plugin:")) {
    return Promise.reject(
      new Error(`MCP module identifier must start with 'plugin:'.`),
    );
  }

  const client = new CustomPluginMCPClient({
    ...arg,
    getToolList,
    callTool,
  });
  registeredCustomPluginMCPs.set(arg.identifier, client);
  return Promise.resolve();
}

export function unregisterMCPModule(identifier: string): Promise<void> {
  registeredCustomPluginMCPs.delete(identifier);
  return Promise.resolve();
}
