import { describeBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import { parseJsonWithSchema } from "@risuai/protocol/boundaries/json.ts";
import { safeParseToolArgsWithSchema } from "./mcpParsing.ts";
import { getChatVar, setChatVar } from "src/ts/parser/chatVar.svelte";
import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { HypaProcesser } from "../memory/hypamemory";
import { z } from "zod";

const graphIndexSchema = z.strictObject({
  name: z.string(),
  summary: z.string(),
  connections: z.array(z.string()).default([]),
});

const graphSchema = z.array(graphIndexSchema);

const writeMemoryArgsSchema = z.strictObject({
  name: z.string(),
  summary: z.string(),
  connections: z.array(z.string()).default([]),
});

const readMemoryArgsSchema = z.strictObject({
  query: z.array(z.string()),
  search_depth: z.number().default(2),
});

type GraphIndex = z.infer<typeof graphIndexSchema>;
type WriteMemoryArgs = z.infer<typeof writeMemoryArgsSchema>;
type ReadMemoryArgs = z.infer<typeof readMemoryArgsSchema>;

function loadGraph(): GraphIndex[] {
  const stored = getChatVar("graphmem_graph");
  if (!stored || stored === "null") return [];
  return parseJsonWithSchema(stored, graphSchema);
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
    args: string | undefined,
  ): Promise<RPCToolCallContent[]> {
    try {
      switch (toolName) {
        case "writeMemory": {
          const parsed = safeParseToolArgsWithSchema(
            args,
            writeMemoryArgsSchema,
          );
          if (!parsed?.success) {
            return [
              { type: "text", text: "Invalid arguments for writeMemory." },
            ];
          }
          return await this.handleWriteMemory(parsed.data);
        }
        case "readMemory": {
          const parsed = safeParseToolArgsWithSchema(
            args,
            readMemoryArgsSchema,
          );
          if (!parsed?.success || parsed.data.query.length === 0) {
            return [
              {
                type: "text",
                text: `Query must be a non-empty array of strings.`,
              },
            ];
          }
          return await this.handleReadMemory(parsed.data);
        }
        default:
          return [{ type: "text", text: `Unknown tool: ${toolName}` }];
      }
    } catch (error) {
      const errorMessage = describeBoundaryError(
        error,
        "Unknown error occurred",
      );
      return [{ type: "text", text: `Error: ${errorMessage}` }];
    }
  }

  private handleWriteMemory(
    args: WriteMemoryArgs,
  ): Promise<RPCToolCallContent[]> {
    const graph = loadGraph();
    graph.push({
      name: args.name,
      summary: args.summary,
      connections: args.connections,
    });

    setChatVar("graphmem_graph", JSON.stringify(graph));
    return Promise.resolve([
      {
        type: "text",
        text: `Memory entry "${args.name}" written successfully.`,
      },
    ]);
  }

  private async handleReadMemory(
    args: ReadMemoryArgs,
  ): Promise<RPCToolCallContent[]> {
    const graph = loadGraph();

    if (graph.length === 0) {
      return [
        {
          type: "text",
          text: `No memory entries found in the graph database.`,
        },
      ];
    }

    const processer = new HypaProcesser();
    await processer.embedDocuments(graph.map((g) => g.name));

    const results: {
      queryTerm: string;
      entries: GraphIndex[];
    }[] = [];
    for (const queryTerm of args.query) {
      const entries = await this.collectEntries(
        processer,
        graph,
        queryTerm,
        args.search_depth,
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
