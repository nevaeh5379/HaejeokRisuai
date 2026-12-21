import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

export class DiceClient extends MCPClientLike {
  constructor() {
    super("internal:dice");
    this.serverInfo.serverInfo.name = "Dice";
    this.serverInfo.serverInfo.version = "1.0.0";
    this.serverInfo.instructions =
      "A tool to roll dice in various formats. like '2d6+3' or 'd20'.";
  }

  getToolList(): Promise<MCPTool[]> {
    return Promise.resolve([
      {
        name: "rollDice",
        description: "Roll dice based on the given notation.",
        inputSchema: {
          type: "object",
          properties: {
            notation: {
              type: "string",
              description: 'The dice notation to roll, e.g., "2d6+3".',
            },
          },
          required: ["notation"],
        },
      },
    ]);
  }

  callTool(
    toolName: string,
    args: unknown,
  ): Promise<RPCToolCallContent[]> {
    if (toolName === "rollDice") {
      const parsedArgs = parseJsonObject(args);
      const notationValue = parsedArgs
        ? objectProperty(parsedArgs, "notation")
        : undefined;
      if (typeof notationValue !== "string") {
        return Promise.reject(new Error("Invalid dice notation"));
      }
      const result = rollDice(notationValue);
      return Promise.resolve([
        {
          type: "text",
          text: `Rolled ${notationValue}: ${result.total} (Details: ${result.details})`,
        },
      ]);
    }
    return Promise.reject(new Error(`Unknown tool: ${toolName}`));
  }
}

function rollDice(notation: string): { total: number; details: string } {
  const dicePattern = /(\d*)d(\d+)([+-]\d+)?/g;
  let match;
  let total = 0;
  const details = [];
  while ((match = dicePattern.exec(notation)) !== null) {
    const count = parseInt(match[1]) || 1;
    const sides = parseInt(match[2]);
    const modifier = match[3] ? parseInt(match[3]) : 0;
    let rollTotal = 0;
    const rolls = [];
    for (let i = 0; i < count; i++) {
      const roll = Math.floor(Math.random() * sides) + 1;
      rolls.push(roll);
      rollTotal += roll;
    }
    rollTotal += modifier;
    total += rollTotal;
    details.push(
      `${count}d${sides}${modifier ? match[3] : ""}: [${rolls.join(", ")}]${modifier ? ` ${match[3]}` : ""} = ${rollTotal}`,
    );
  }
  return { total, details: details.join("; ") };
}
