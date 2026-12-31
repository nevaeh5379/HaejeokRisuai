//Although these are TECHNICALLY not MCPs, but for the users, we will stick to that name

import type { MCPToolCallContext } from "./mcp.ts";
import type { JsonRpcPayload } from "./mcpParsing.ts";
import type {
  MCPServerCapabilities,
  MCPServerInfo,
  MCPTool,
  RPCToolCallContent,
} from "./mcplib";

//template for MCPClient-like classes that can be used in the MCP system
//Original MCPClient is located in src/ts/process/mcp/mcplib.ts

export class MCPClientLike {
  url: string;
  serverInfo: MCPServerInfo;

  constructor(url: string) {
    this.url = url;
    const capabilities: MCPServerCapabilities = {
      tools: {},
    };
    this.serverInfo = {
      protocolVersion: "2025-03-26",
      capabilities,
      serverInfo: {
        name: "Internal Tool",
        version: "1.0.0",
      },
    };
  }

  checkHandshake(): Promise<MCPServerInfo> {
    return Promise.resolve(this.serverInfo);
  }

  getToolList(): Promise<MCPTool[]> {
    return Promise.resolve([]);
  }

  callTool(
    toolName: string,
    args: JsonRpcPayload | undefined,
    context?: MCPToolCallContext,
  ): Promise<RPCToolCallContent[]> {
    void args;
    void context;
    return Promise.resolve([
      {
        type: "text",
        text: `Tool ${toolName} not implemented`,
      },
    ]);
  }

  destroy() {
    // No cleanup needed for internal tools
  }
}
