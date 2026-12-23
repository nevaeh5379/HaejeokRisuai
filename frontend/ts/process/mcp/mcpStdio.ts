import { v4 } from "uuid";
import { isTauri } from "src/ts/core/platform";
import { sleep } from "src/ts/util/util";
import { parseJsonTextObject, parseRpcMessage } from "./mcpParsing.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { MCPClient, type JsonRPC } from "./mcplib";

export type StdioMcpResolution =
  | { kind: "url"; url: string }
  | { kind: "client"; client: MCPClient };

function parseCommandArgs(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) =>
      typeof item === "string" ? item : String(item),
    );
  }
  return [typeof value === "string" ? value : String(value)];
}

function parseEnv(value: unknown): Record<string, string> {
  const obj = parseJsonObject(value);
  if (!obj) return {};
  const env: Record<string, string> = {};
  for (const [key, raw] of Object.entries(obj)) {
    if (typeof raw === "string") env[key] = raw;
    else if (raw !== null) env[key] = String(raw);
  }
  return env;
}

type PingState = { gotPong: boolean };

async function waitForStdioPong(
  child: { write(data: string): Promise<void> },
  pingIds: string[],
  state: PingState,
): Promise<void> {
  //ping-pong before handshake, ensure MCP is ready
  for (let i = 0; i < 10; i++) {
    const pingId = v4();
    pingIds.push(pingId);
    console.log("Sending ping to MCP:", pingId);
    await child.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: pingId,
        method: "ping",
      }),
    );
    await sleep(1000);
    if (state.gotPong) break;
  }
  if (!state.gotPong) throw new Error("MCP did not respond");
}

async function createStdioClient(
  mcp: string,
  command: string,
  args: string[],
  env: Record<string, string>,
): Promise<MCPClient> {
  if (!isTauri) {
    throw new Error("stdio MCPs are only supported in Local Version");
  }

  const { Command } = await import("@tauri-apps/plugin-shell");
  const listeners = new Set<(message: JsonRPC) => void | Promise<void>>();
  const cmd = Command.create(command, args, { env: env });
  const pingState: PingState = { gotPong: false };
  const pingIds: string[] = [];
  cmd.stdout.on("data", (line) => {
    console.log("MCP JSON:", line);
    try {
      const text = typeof line === "string" ? line : String(line);
      const raw: unknown = JSON.parse(text);
      const data = parseRpcMessage(raw);
      if (!data) return;
      if (typeof data.id === "string" && pingIds.includes(data.id)) {
        pingState.gotPong = true;
        return;
      }
      for (const listener of listeners) void listener(data);
    } catch (error) {
      console.error("Failed to parse MCP JSON:", error);
    }
  });
  const child = await cmd.spawn();

  const client = new MCPClient(mcp);
  client.customTransport = {
    send: async (data) => {
      console.log("Sending data to MCP:", data);
      await child.write(JSON.stringify(data));
    },
    addListener: (callback) => {
      listeners.add(callback);
    },
    removeListener: (callback) => {
      listeners.delete(callback);
    },
  };

  client.onDestroy = () => {
    void child.kill();
    for (const listener of listeners) {
      client.customTransport?.removeListener(listener);
    }
  };

  await waitForStdioPong(child, pingIds, pingState);
  return client;
}

export async function resolveStdioMcp(
  mcp: string,
): Promise<StdioMcpResolution> {
  const MCPJSON = mcp.slice("stdio:".length);
  const data = parseJsonTextObject(MCPJSON);
  if (!data) throw new Error("MCP JSON does not contain a valid URL");
  const url = data.url;
  if (url) {
    if (typeof url !== "string") {
      throw new Error("MCP JSON does not contain a valid URL");
    }
    return { kind: "url", url };
  }
  const command = data.command;
  const argsValue = data.args;
  if (!command || !argsValue) {
    throw new Error("MCP JSON does not contain a valid URL");
  }
  if (typeof command !== "string") {
    throw new Error("MCP JSON does not contain a valid URL");
  }
  const args = parseCommandArgs(argsValue);
  const env = parseEnv(data.env);
  const client = await createStdioClient(mcp, command, args, env);
  return { kind: "client", client };
}
