import { getChatVar, setChatVar } from "src/ts/parser/chatVar.svelte";
import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { HypaProcesser } from "../memory/hypamemory";
import { parseJsonObject, parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

type GraphIndex = {
  name: string;
  summary: string;
  connections: string[];
};

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string") result.push(item);
  }
  return result;
}

function parseGraphIndex(value: unknown): GraphIndex | null {
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const name = objectProperty(obj, "name");
  const summary = objectProperty(obj, "summary");
  if (typeof name !== "string" || typeof summary !== "string") return null;
  return {
    name,
    summary,
    connections: parseStringArray(objectProperty(obj, "connections")),
  };
}

function loadGraph(): GraphIndex[] {
  try {
    const raw: unknown = JSON.parse(getChatVar("graphmem_graph"));
    const parsed = parseJsonValue(raw);
    if (!Array.isArray(parsed)) return [];
    const graph: GraphIndex[] = [];
    for (const item of parsed) {
      const entry = parseGraphIndex(item);
      if (entry) graph.push(entry);
    }
    return graph;
  } catch {
    return [];
  }
}

export class GraphMemClient extends MCPClientLike {
  constructor() {
    super("internal:graphmem");
    this.serverInfo.serverInfo.name = "GraphMem";
    this.serverInfo.serverInfo.version = "1.0.0";
    this.serverInfo.instructions = "Memory management using graph database.";
  }

  getToolList(): Promise<MCPTool[]> {
    return Promise.resolve<MCPTool[]>([
      {
        name: "writeMemory",
        description: "Write a memory entry to the graph database.",
        inputSchema: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "The name of the memory entry.",
            },
            summary: {
              type: "string",
              description: "A brief summary of the memory entry.",
            },
            connections: {
              type: "array",
              items: {
                type: "string",
                description: "Names of related memory entries.",
              },
              description: "Connections to other memory entries.",
            },
          },
          required: ["name", "summary"],
        },
      },
      {
        name: "readMemory",
        description: "Read a memory entry from the graph database.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "array",
              items: {
                type: "string",
              },
              description: "The query terms to search for memory entries.",
            },
            search_depth: {
              type: "number",
              description:
                "The depth of connections to explore in the graph. default is 2.",
            },
          },
          required: ["query"],
        },
      },
    ]);
  }

  async callTool(
    toolName: string,
    args: unknown,
  ): Promise<RPCToolCallContent[]> {
    try {
      switch (toolName) {
        case "writeMemory": {
          return await this.handleWriteMemory(args);
        }
        case "readMemory": {
          return await this.handleReadMemory(args);
        }
        default:
          return [{ type: "text", text: `Unknown tool: ${toolName}` }];
      }
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error occurred";
      return [{ type: "text", text: `Error: ${errorMessage}` }];
    }
  }

  private handleWriteMemory(args: unknown): Promise<RPCToolCallContent[]> {
    const parsedArgs = parseJsonObject(args);
    const nameValue = parsedArgs
      ? objectProperty(parsedArgs, "name")
      : undefined;
    const summaryValue = parsedArgs
      ? objectProperty(parsedArgs, "summary")
      : undefined;
    const connectionsValue = parsedArgs
      ? objectProperty(parsedArgs, "connections")
      : undefined;
    const name = typeof nameValue === "string" ? nameValue : String(nameValue);
    const summary =
      typeof summaryValue === "string" ? summaryValue : String(summaryValue);
    const connections =
      connectionsValue === undefined ? [] : parseStringArray(connectionsValue);

    const graph = loadGraph();
    graph.push({ name, summary, connections });

    setChatVar("graphmem_graph", JSON.stringify(graph));
    return Promise.resolve([
      { type: "text", text: `Memory entry "${name}" written successfully.` },
    ]);
  }

  private async handleReadMemory(
    args: unknown,
  ): Promise<RPCToolCallContent[]> {
    const parsedArgs = parseJsonObject(args);
    const queryValue = parsedArgs
      ? objectProperty(parsedArgs, "query")
      : undefined;
    const depthValue = parsedArgs
      ? objectProperty(parsedArgs, "search_depth")
      : undefined;
    let searchDepth = 2;
    if (typeof depthValue === "number") searchDepth = depthValue;
    else if (depthValue !== undefined) searchDepth = Number(depthValue);

    const graph = loadGraph();

    if (!Array.isArray(queryValue) || queryValue.length === 0) {
      return [
        { type: "text", text: `Query must be a non-empty array of strings.` },
      ];
    }

    if (graph.length === 0) {
      return [
        {
          type: "text",
          text: `No memory entries found in the graph database.`,
        },
      ];
    }

    const query = parseStringArray(queryValue);
    const processer = new HypaProcesser();
    await processer.embedDocuments(graph.map((g) => g.name));

    const results: {
      queryTerm: string;
      entries: GraphIndex[];
    }[] = [];
    for (const queryTerm of query) {
      const entries = await this.collectEntries(
        processer,
        graph,
        queryTerm,
        searchDepth,
      );
      results.push({ queryTerm, entries });
    }

    return [{ type: "text", text: JSON.stringify(results, null, 2) }];
  }

  private async collectEntries(
    processer: HypaProcesser,
    graph: GraphIndex[],
    queryTerm: string,
    searchDepth: number,
  ): Promise<GraphIndex[]> {
    let currentEntries: GraphIndex[] = [];
    let toSearch: string[] = [queryTerm];
    for (let depth = 0; depth < searchDepth; depth++) {
      const newEntries = await this.searchTerms(
        processer,
        graph,
        toSearch,
        currentEntries,
      );
      currentEntries = currentEntries.concat(newEntries);
      toSearch = newEntries.flatMap((e) => e.connections);
    }
    return currentEntries;
  }

  private async searchTerms(
    processer: HypaProcesser,
    graph: GraphIndex[],
    searchTerms: string[],
    currentEntries: GraphIndex[],
  ): Promise<GraphIndex[]> {
    const newEntries: GraphIndex[] = [];
    for (const searchTerm of searchTerms) {
      const searched = await processer.similaritySearch(searchTerm);
      for (const entry of searched) {
        const found = graph.find((g) => g.name === entry);
        if (found && !currentEntries.includes(found)) {
          newEntries.push(found);
        }
      }
    }
    return newEntries;
  }
}
