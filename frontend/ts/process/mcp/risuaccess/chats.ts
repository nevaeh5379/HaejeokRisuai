import {
  type MCPTool,
  MCPToolHandler,
  type RPCToolCallContent,
} from "../mcplib";
import type { MCPToolCallContext } from "../mcp";
import type { Message } from "@risuai/protocol/domain/database.ts";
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
    const storage = await getSqlStorage();
    const lookupKey =
      id || context?.chatTarget?.characterId || context?.currentChar?.chaId || "";

    if (!lookupKey) {
      return [
        {
          type: "text",
          text: `Error: Character with ID ${id} not found.`,
        },
      ];
    }

    let characterId: string | undefined;
    let characterName: string | undefined;

    try {
      const char = await storage.character.read(lookupKey, "name", "type");
      if ((char.type as string) === "group") {
        return [
          {
            type: "text",
            text: `Error: The id pointed to a group chat, not a character.`,
          },
        ];
      }
      characterId = lookupKey;
      characterName = char.name;
    } catch {
      const matches = await storage.character.searchByName(lookupKey, 10);
      const exactMatch = matches.find((entry) => entry.name === lookupKey);
      if (!exactMatch) {
        return [
          {
            type: "text",
            text: `Error: Character with ID ${id} not found.`,
          },
        ];
      }
      if (exactMatch.kind === "group") {
        return [
          {
            type: "text",
            text: `Error: The id pointed to a group chat, not a character.`,
          },
        ];
      }
      characterId = exactMatch.id;
      characterName = exactMatch.name;
    }

    if (count > 100) count = 100;
    if (count < 1) count = 1;
    if (offset < 0) offset = 0;

    let chatId =
      context?.chatTarget?.characterId === characterId
        ? context.chatTarget.chatId
        : undefined;

    if (!chatId) {
      const [chat] = await storage.chat.list(characterId, {
        offset: 0,
        limit: 1,
      });
      chatId = chat?.id;
    }

    if (!chatId) {
      return [
        {
          type: "text",
          text: `Error: No chat found for character ${characterName}.`,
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
      text: `${entry.role === "char" ? characterName : "User"}: ${entry.data}`,
    }));

    return [
      {
        type: "text",
        text: JSON.stringify(ordered),
      },
    ];
  }
}
