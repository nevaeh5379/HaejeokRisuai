import { requestChatData } from "../request/chatRequestOrchestrator";
import { MCPClientLike } from "./internalmcp";
import type { MCPToolCallContext } from "./mcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

type ChatMessageInput = {
  role: string;
  content: string;
};

function parseMessageInput(value: unknown): ChatMessageInput | null {
  if (!value || typeof value !== "object") return null;
  const role = objectProperty(value, "role");
  const content = objectProperty(value, "content");
  if (typeof role !== "string" || typeof content !== "string") return null;
  return { role, content };
}

function parseMessagesInput(value: unknown): ChatMessageInput[] | null {
  if (!Array.isArray(value)) return null;
  const result: ChatMessageInput[] = [];
  for (const item of value) {
    const parsed = parseMessageInput(item);
    if (!parsed) return null;
    result.push(parsed);
  }
  return result;
}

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
    args: unknown,
    context?: MCPToolCallContext,
  ): Promise<RPCToolCallContent[]> {
    if (methodName === "runLLM") {
      const parsedArgs = parseJsonObject(args);
      const modelValue = parsedArgs ? objectProperty(parsedArgs, "model") : undefined;
      const messagesValue = parsedArgs
        ? objectProperty(parsedArgs, "messages")
        : undefined;
      const messages = parseMessagesInput(messagesValue);
      if (!modelValue || !messages || !Array.isArray(messagesValue)) {
        return [
          {
            type: "text",
            text: "Invalid arguments for runLLM. Please provide a valid model and messages.",
          },
        ];
      }

      const r = await requestChatData(
        {
          formated: messages,
          bias: {},
          currentChar: context?.currentChar,
          triggerTarget: context?.chatTarget,
        },
        modelValue === "lite" ? "otherAx" : "model",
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
