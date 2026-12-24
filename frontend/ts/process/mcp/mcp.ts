import {
  MCPClient,
  type MCPServerInfo,
  type MCPTool,
  type RPCToolCallContent,
} from "./mcplib";
import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { getModuleMcps } from "../modules/modules";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { isTauri } from "src/ts/core/platform";
import { alertError, alertInput, alertNormal } from "src/ts/gui/alert";
import { v4 } from "uuid";
import type { MCPClientLike } from "./internalmcp";
import localforage from "localforage";
import { registeredCustomPluginMCPs } from "./pluginmcp";
import { Mutex } from "../../util/mutex";
import type { ChatExecutionTarget } from "../request/requestContracts";
import type { JsonValue } from "@risuai/protocol/json.ts";
import { resolveStdioMcp } from "./mcpStdio";

export type MCPToolWithURL = MCPTool & {
  mcpURL: string;
};

export type MCPToolCallContext = {
  currentChar?: CharacterFields | character;
  chatTarget?: ChatExecutionTarget;
};

type MCPClientEntry = MCPClient | MCPClientLike;

export const MCPs: Record<string, MCPClientEntry | undefined> = {};
export const callOnlyMCPs: Record<string, MCPClientEntry | undefined> = {};
const callOnlyMCPUrls = ["internal:risuai"];

const mcpInitializationMutex = new Mutex();

const MCP_IMPORT_OPTIONS: [string, string][] = [
  ["internal:aiaccess", "LLM Call Client (internal:aiaccess)"],
  ["internal:risuai", "Risu Access Client (internal:risuai)"],
  ["internal:fs", "File System Client (internal:fs)"],
  ["internal:googlesearch", "Google Search Client (internal:googlesearch)"],
  ["internal:dice", "Dice Tool Client (internal:dice)"],
  ["internal:graphmem", "Graph Memory Client (internal:graphmem)"],
  ["https://mcp.paypal.com/sse", "PayPal MCP (https://mcp.paypal.com/sse)"],
  ["https://mcp.linear.app/sse", "Linear MCP (https://mcp.linear.app/sse)"],
  [
    "https://rag-mcp-2.whatsmcp.workers.dev/sse",
    "OneContext MCP (https://rag-mcp-2.whatsmcp.workers.dev/sse)",
  ],
  [
    "https://browser.mcp.cloudflare.com/sse",
    "Cloudflare Browser MCP (https://browser.mcp.cloudflare.com/sse)",
  ],
  [
    "https://mcp.deepwiki.com/mcp",
    "DeepWiki MCP (https://mcp.deepwiki.com/mcp)",
  ],
];

async function createInternalClient(
  mcp: string,
): Promise<MCPClientEntry | null> {
  switch (mcp) {
    case "internal:fs": {
      const { FileSystemClient } = await import("./filesystemclient");
      return new FileSystemClient();
    }
    case "internal:risuai": {
      const { RisuAccessClient } = await import("./risuaccess");
      return new RisuAccessClient();
    }
    case "internal:aiaccess": {
      const { AIAccessClient } = await import("./aiaccess");
      return new AIAccessClient();
    }
    case "internal:googlesearch": {
      const { GoogleSearchClient } = await import("./googlesearchclient");
      return new GoogleSearchClient();
    }
    case "internal:graphmem": {
      const { GraphMemClient } = await import("./graphmem");
      return new GraphMemClient();
    }
    case "internal:dice": {
      const { DiceClient } = await import("./dice");
      return new DiceClient();
    }
    default:
      return null;
  }
}

function createRefreshTokenCallbacks(mcp: string): {
  registerRefresh: typeof MCPClient.prototype.registerRefreshToken;
  getRefresh: typeof MCPClient.prototype.getRefreshToken;
} {
  const registerRefresh: typeof MCPClient.prototype.registerRefreshToken = (
    arg,
  ) => {
    void (async () => {
      const sql = await getSqlStorage();
      const authRefreshes = (await sql.setting.get("authRefreshes")) ?? [];
      await sql.setting.set("authRefreshes", [
        ...authRefreshes,
        { url: mcp, ...arg },
      ]);
    })().catch((error) => {
      console.error(`MCP: Failed to store refresh token for ${mcp}:`, error);
    });
  };

  const getRefresh: typeof MCPClient.prototype.getRefreshToken = async () => {
    const sql = await getSqlStorage();
    const authRefreshes = (await sql.setting.get("authRefreshes")) ?? [];
    const refresh = authRefreshes.find((r) => r.url === mcp);
    if (!refresh) {
      throw new Error(`No refresh token stored for MCP ${mcp}`);
    }
    return refresh;
  };

  return { registerRefresh, getRefresh };
}

async function initializeHttpMcp(mcp: string, mcpUrl: string): Promise<void> {
  const { registerRefresh, getRefresh } = createRefreshTokenCallbacks(mcp);
  try {
    if (!mcpUrl.startsWith("https://") && !mcpUrl.startsWith("http://")) {
      throw new Error("Invalid MCP URL");
    }

    const mcpClient = new MCPClient(mcpUrl);
    mcpClient.registerRefreshToken = registerRefresh;
    mcpClient.getRefreshToken = getRefresh;
    await mcpClient.checkHandshake();
    MCPs[mcp] = mcpClient;
  } catch (error) {
    console.error(`MCP: Failed to initialize MCP at ${mcp}:`, error);
  }
}

async function initializeInternalMcp(mcp: string): Promise<boolean> {
  if (!mcp.startsWith("internal:")) return false;
  const client = await createInternalClient(mcp);
  if (!client) throw new Error(`Unknown internal MCP: ${mcp}`);
  MCPs[mcp] = client;
  await client.checkHandshake();
  return true;
}

async function initializePluginMcp(mcp: string): Promise<boolean> {
  if (!mcp.startsWith("plugin:")) return false;
  const customMCP = registeredCustomPluginMCPs.get(mcp);
  if (!customMCP) return false;
  MCPs[mcp] = customMCP;
  await customMCP.checkHandshake();
  return true;
}

async function initializeStdioMcp(mcp: string): Promise<string | null> {
  if (!mcp.startsWith("stdio:")) return mcp;
  if (isTauri) {
    console.warn("STDIO MCP is temporarily disabled on Tauri for security.");
    return null;
  }
  try {
    const outcome = await resolveStdioMcp(mcp);
    if (outcome.kind === "url") return outcome.url;
    await outcome.client.checkHandshake();
    MCPs[mcp] = outcome.client;
    return null;
  } catch (error) {
    throw new Error(`Failed to parse MCP JSON: ${error}`, { cause: error });
  }
}

async function initializeOneMcp(mcp: string): Promise<void> {
  if (MCPs[mcp]) return;
  if (await initializeInternalMcp(mcp)) return;
  if (await initializePluginMcp(mcp)) return;
  const mcpUrl = await initializeStdioMcp(mcp);
  if (mcpUrl === null) return;
  await initializeHttpMcp(mcp, mcpUrl);
}

function appendCallOnlyUrls(
  mcpUrls: string[],
): string[] {
  const missing: string[] = [];
  for (const mcp of callOnlyMCPUrls) {
    if (!mcpUrls.includes(mcp)) {
      mcpUrls.push(mcp);
      missing.push(mcp);
    }
  }
  return missing;
}

async function initializeMCPsUnlocked(
  additionalMCPs?: string[],
  character?: character | groupChat,
) {
  const mcpUrls = [...(await getModuleMcps(character))];
  if (additionalMCPs && additionalMCPs.length > 0) {
    for (const mcp of additionalMCPs) {
      if (!mcpUrls.includes(mcp)) mcpUrls.push(mcp);
    }
  }

  const visibleMCPUrls = [...mcpUrls];
  const callOnlyMCPUrlsThatIsNotInDefault = appendCallOnlyUrls(mcpUrls);

  for (const mcp of mcpUrls) {
    await initializeOneMcp(mcp);
  }

  for (const mcp of callOnlyMCPUrlsThatIsNotInDefault) {
    const client = MCPs[mcp];
    if (client) callOnlyMCPs[mcp] = client;
  }

  return visibleMCPUrls;
}

export async function initializeMCPs(
  additionalMCPs?: string[],
  character?: character | groupChat,
) {
  return mcpInitializationMutex.runExclusive(() =>
    initializeMCPsUnlocked(additionalMCPs, character),
  );
}

export async function getMCPTools(
  additionalMCPs?: string[],
  character?: character | groupChat,
) {
  const mcpUrls = await initializeMCPs(additionalMCPs, character);
  const tools: MCPToolWithURL[] = [];
  for (const key of mcpUrls) {
    const client = MCPs[key];
    if (!client) continue;
    const t = (await client.getToolList()).map((tool) => {
      return {
        ...tool,
        mcpURL: key,
      };
    });

    tools.push(...t);
  }
  return tools;
}

export async function getMCPMeta(additionalMCPs?: string[]) {
  const mcpUrls = await initializeMCPs(additionalMCPs);
  const meta: Record<string, MCPServerInfo | undefined> = {};
  for (const key of mcpUrls) {
    const client = MCPs[key];
    if (client) meta[key] = client.serverInfo;
  }

  return meta;
}

export async function callMCPTool(
  methodName: string,
  args: unknown,
  mcpURL?: string,
  context?: MCPToolCallContext,
): Promise<RPCToolCallContent[]> {
  if (mcpURL) {
    await initializeMCPs([mcpURL]);
    const client = MCPs[mcpURL] ?? callOnlyMCPs[mcpURL];
    if (client) return await client.callTool(methodName, args, context);
  }

  const visibleMCPUrls = await initializeMCPs();
  const candidateUrls = new Set(visibleMCPUrls);
  for (const url of callOnlyMCPUrls) candidateUrls.add(url);
  for (const key of candidateUrls) {
    const client = MCPs[key] ?? callOnlyMCPs[key];
    if (!client) continue;
    const tools = await client.getToolList();
    const tool = tools.find((t) => t.name === methodName);
    if (tool) return await client.callTool(methodName, args, context);
  }
  return [
    {
      type: "text",
      text: `Tool ${methodName} not found on any MCP`,
    },
  ];
}

//Currently just a wrapper for getMCPTools, but can be extended later for more than MCPs
export async function getTools(character?: character | groupChat) {
  return await getMCPTools(undefined, character);
}

//Currently just a wrapper for callMCPTool, but can be extended later for more than MCPs
export async function callTool(
  methodName: string,
  args: unknown,
  mcpURL?: string,
  context?: MCPToolCallContext,
) {
  return await callMCPTool(methodName, args, mcpURL, context);
}

const LOOPBACK_MCP_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
]);

/**
 * Validates whether an MCP import URI uses an allowed scheme or loopback HTTP endpoint.
 * MCP 가져오기 URI가 허용된 스킴 또는 루프백 HTTP 엔드포인트를 사용하는지 검증함.
 */
function isValidMcpImportInput(x: string): boolean {
  try {
    const parsed = new URL(x);
    if (
      parsed.protocol === "https:" ||
      parsed.protocol === "internal:" ||
      parsed.protocol === "stdio:" ||
      parsed.protocol === "plugin:"
    ) {
      return true;
    }
    return (
      parsed.protocol === "http:" && LOOPBACK_MCP_HOSTS.has(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function createMCPInstalledModule(url: string, meta: MCPServerInfo): RisuModule {
  return {
    name: meta.serverInfo.name,
    description: "MCP from " + url,
    mcp: {
      url: url,
    },
    id: v4(),
    lorebook: [
      {
        comment: "MCP Info",
        content: `@@mcp\n\n<MCP Info>Name:${meta.serverInfo.name}\nVersion:${meta.serverInfo.version}\nInst:${meta.instructions ?? "None"}</MCP Info>`,
        key: "",
        alwaysActive: true,
        secondkey: "",
        insertorder: 0,
        mode: "normal",
        selective: false,
      },
    ],
  };
}

async function installImportedMcpModule(
  installedModule: RisuModule,
): Promise<void> {
  const sql = await getSqlStorage();
  await batchStorageNotifications(async () => {
    const created = await sql.module.create(
      installedModule.name || "Untitled Module",
    );
    const { id: _ignoredId, ...patch } = installedModule;
    void _ignoredId;
    await created.update(patch);
    const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
    if (!currentOrder.includes(created.id)) {
      await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
    }
  });
}

export async function importMCPModule() {
  const x = await alertInput(
    "Please enter the URL of the MCP module to import:",
    MCP_IMPORT_OPTIONS,
  );

  if (!isValidMcpImportInput(x)) {
    void alertError("Invalid URL");
    return;
  }
  try {
    const metas = await getMCPMeta([x]);
    console.log(metas);
    const meta = metas[x];
    if (!meta) {
      void alertError("MCP module not found or invalid URL");
      return;
    }
    const installedModule = createMCPInstalledModule(x, meta);
    await installImportedMcpModule(installedModule);
    alertNormal(
      `MCP module imported successfully!\nName: ${meta.serverInfo.name}`,
    );
  } catch (error) {
    void alertError(error);
  }
}

export type toolCallData = {
  call: {
    id: string;
    name: string;
    arg: JsonValue;
  };
  response: RPCToolCallContent[];
};

const inst = localforage.createInstance({
  name: "mcp-tool-calls",
  storeName: "mcp-tool-calls",
});

export async function encodeToolCall(call: toolCallData) {
  call.call.id = call.call.id || v4();
  await inst.setItem(call.call.id, call);
  return `<tool_call>${call.call.id}\uf100${call.call.name}</tool_call>\n\n`;
}

export async function decodeToolCall(
  text: string,
): Promise<toolCallData | undefined> {
  let value = text.trim();
  if (value.startsWith("<tool_call>")) {
    value = value.slice("<tool_call>".length).trim();
  }

  if (value.endsWith("</tool_call>")) {
    value = value.slice(0, -"</tool_call>".length).trim();
  }

  const [callId] = value.split("\uf100");
  if (!callId) return undefined;

  const call = await inst.getItem<toolCallData>(callId);
  if (!call) return undefined;

  return call;
}
