import { v4 } from "uuid";
import { isTauri } from "src/ts/core/platform";
import { sleep } from "src/ts/util/util";
import { z } from "zod";
import { parseRpcMessage } from "./mcpParsing.ts";
import { MCPClient, type JsonRPC } from "./mcplib";

export type StdioMcpResolution =
  | { kind: "url"; url: string }
  | { kind: "client"; client: MCPClient };

const commandArgSchema = z.union([z.string(), z.number(), z.boolean()]);

const commandArgsSchema = z
  .union([z.array(commandArgSchema), commandArgSchema])
  .transform((value) => {
    const items = Array.isArray(value) ? value : [value];
    return items.map((item) => String(item));
  });

const envSchema = z
  .record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  )
  .transform((entries) => {
    const env: Record<string, string> = {};
    for (const [key, raw] of Object.entries(entries)) {
      if (typeof raw === "string") env[key] = raw;
      else if (raw !== null) env[key] = String(raw);
    }
    return env;
  });

const stdioMcpConfigSchema = z.strictObject({
  url: z.string().optional(),
  command: z.string().optional(),
  args: commandArgsSchema.optional(),
  env: envSchema.default({}),
});

function parseStdioMcpConfig(text: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = stdioMcpConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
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
  const data = parseStdioMcpConfig(MCPJSON);
  if (!data) throw new Error("MCP JSON does not contain a valid URL");
  if (data.url) return { kind: "url", url: data.url };
  if (!data.command || !data.args) {
    throw new Error("MCP JSON does not contain a valid URL");
  }
  const client = await createStdioClient(
    mcp,
    data.command,
    data.args,
    data.env,
  );
  return { kind: "client", client };
}
