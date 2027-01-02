import { chatRoleSchema } from "@risuai/protocol/domain/chatMessageSchemas.ts";
import { requestChatData } from "../request/chatRequestOrchestrator";
import { MCPClientLike } from "./internalmcp";
import type { MCPToolCallContext } from "./mcp";
import { safeParseToolArgsWithSchema } from "./mcpParsing.ts";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { z } from "zod";

const chatMessageInputSchema = z.strictObject({
  role: chatRoleSchema,
  content: z.string(),
});
const runLLMArgsSchema = z.strictObject({
  model: z.string().min(1),
  messages: z.array(chatMessageInputSchema),
});

export class AIAccessClient extends MCPClientLike {
  private directoryHandle: FileSystemDirectoryHandle | null = null;
  private initialized: boolean = false;

  constructor() {
    super("internal:aiaccess");
    this.serverInfo.serverInfo.name = "AI Access Client";
    this.serverInfo.instructions =
      "Client for accessing AI services and tools.";
  }

  getToolList(): Promise<MCPTool[]> {
    return Promise.resolve([
      {
        name: "runLLM",
        description:
          "Run a large language model (LLM) with specified parameters.",
        inputSchema: {
          type: "object",
          properties: {
            model: {
              type: "string",
              description:
                'The type of the LLM to use. "normal" for full model, "lite" for a smaller, faster model.',
              enum: ["normal", "lite"],
            },
            messages: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  role: {
                    type: "string",
                    enum: ["user", "assistant", "system"],
                    description: "The role of the message sender.",
                  },
                  content: {
                    type: "string",
                    description: "The content of the message.",
                  },
                },
                required: ["role", "content"],
              },
              description: "Messages to send to the LLM.",
            },
          },
          required: ["model", "messages"],
        },
      },
    ]);
  }

  async callTool(
    methodName: string,
    args: string | undefined,
    context?: MCPToolCallContext,
  ): Promise<RPCToolCallContent[]> {
    if (methodName === "runLLM") {
      const parsed = safeParseToolArgsWithSchema(args, runLLMArgsSchema);
      if (!parsed?.success) {
        return [
          {
            type: "text",
            text: "Invalid arguments for runLLM. Please provide a valid model and messages.",
          },
        ];
      }

      const r = await requestChatData(
        {
          formated: parsed.data.messages,
          bias: {},
          currentChar: context?.currentChar,
          triggerTarget: context?.chatTarget,
        },
        parsed.data.model === "lite" ? "otherAx" : "model",
      );

      return [
        {
          type: "text",
          text: JSON.stringify({
            success: r.type === "success",
            message: r.result,
          }),
        },
      ];
    }
    return [
      {
        type: "text",
        text: `Method ${methodName} not found.`,
      },
    ];
  }
}
