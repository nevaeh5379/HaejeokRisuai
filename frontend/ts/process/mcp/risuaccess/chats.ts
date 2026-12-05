import {
  type MCPTool,
  MCPToolHandler,
  type RPCToolCallContent,
} from "../mcplib";
import { getCharacter } from "./utils";
import type { MCPToolCallContext } from "../mcp";
import type { groupChat, Message } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { getSqlStorage } from "../../../storage/sql/sqlStorageFactory";

export class ChatHandler extends MCPToolHandler {
  getTools(): MCPTool[] {
    return [
      {
        name: "risu-get-chat-history",
        description:
          "Get the chat history with user and a Risuai character. ordered by time, newest first.",
        inputSchema: {
          type: "object",
          properties: {
            id: {
              type: "string",
              description:
                "The ID or name of the Risuai character. This can be a character name or ID. if its blank string, it will use the current character.",
            },
            count: {
              type: "integer",
              description:
                "The number of chat history entries to retrieve. maximum and default is 20.",
              default: 20,
            },
            offset: {
              type: "integer",
              description:
                "The offset to start retrieving chat history entries from. This is useful for pagination.",
            },
          },
          required: ["id"],
        },
      },
    ];
  }

  async handle(
    toolName: string,
    args: any,
    context?: MCPToolCallContext,
  ): Promise<RPCToolCallContent[] | null> {
    if (toolName === "risu-get-chat-history") {
      return await this.getChatHistory(
        args.id,
        args.count,
        args.offset,
        context,
      );
    }

    return null;
  }

  /**
   * Retrieves paginated chat history (newest first) for a character directly from SQL storage.
   *
   * @param id - Character ID or name.
   * @param count - Number of messages to return (clamped to 1..100).
   * @param offset - Number of newest messages to skip (clamped to >= 0).
   * @param context - Optional MCP call context containing the active chat target.
   * @returns Serialized chat history entries as RPC tool call content.
   */
  async getChatHistory(
    id: string,
    count: number = 20,
    offset: number = 0,
    context?: MCPToolCallContext,
  ): Promise<RPCToolCallContent[]> {
    const char: character | groupChat = getCharacter(id);
    if (!char) {
      return [
        {
          type: "text",
          text: `Error: Character with ID ${id} not found.`,
        },
      ];
    }

    if (char.type === "group") {
      return [
        {
          type: "text",
          text: `Error: The id pointed to a group chat, not a character.`,
        },
      ];
    }

    if (count > 100) count = 100;
    if (count < 1) count = 1;
    if (offset < 0) offset = 0;

    const storage = await getSqlStorage();
    const chatPage = Math.max(0, char.chatPage ?? 0);
    let chatId =
      context?.chatTarget?.characterId === char.chaId
        ? context.chatTarget.chatId
        : undefined;

    if (!chatId) {
      const [chat] = await storage.chat.list(char.chaId, {
        offset: chatPage,
        limit: 1,
      });
      chatId = chat?.id;
    }

    if (!chatId) {
      return [
        {
          type: "text",
          text: `Error: Chat ${chatPage} not found for character ${char.name}.`,
        },
      ];
    }

    let messages: Message[] = [];
    if (offset === 0) {
      const page = await storage.message.page(chatId, undefined, count);
      messages = page.messages;
    } else {
      const meta = await storage.message.page(chatId, undefined, 1);
      const before = meta.total - offset;
      if (before > 0) {
        const page = await storage.message.page(chatId, before, count);
        messages = page.messages;
      }
    }

    // storage.message.page returns chronological order; reverse for newest-first output.
    const history = [...messages].reverse();

    const ordered = history.map((entry) => ({
      type: "text",
      text: `${entry.role === "char" ? char.name : "User"}: ${entry.data}`,
    }));

    return [
      {
        type: "text",
        text: JSON.stringify(ordered),
      },
    ];
  }
}
