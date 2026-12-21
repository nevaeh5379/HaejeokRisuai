import {
  type MCPTool,
  MCPToolHandler,
  type RPCToolCallContent,
} from "../mcplib";
import type { MCPToolCallContext } from "../mcp";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { getSqlStorage } from "../../../storage/sql/sqlStorageFactory";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type { JsonObject } from "@risuai/protocol/json.ts";

function readString(obj: JsonObject, key: string): string | undefined {
  const value = objectProperty(obj, key);
  return typeof value === "string" ? value : undefined;
}

function readNumber(obj: JsonObject, key: string): number | undefined {
  const value = objectProperty(obj, key);
  return typeof value === "number" ? value : undefined;
}

type LookupResult =
  | { ok: true; id: string; name: string }
  | { ok: false; text: string };

async function lookupCharacter(
  storage: Awaited<ReturnType<typeof getSqlStorage>>,
  lookupKey: string,
  originalId: string,
): Promise<LookupResult> {
  try {
    const char = await storage.character.read(lookupKey, "name", "type");
    const rawType: unknown = char.type;
    if (rawType === "group") {
      return {
        ok: false,
        text: `Error: The id pointed to a group chat, not a character.`,
      };
    }
    return { ok: true, id: lookupKey, name: char.name };
  } catch {
    const matches = await storage.character.searchByName(lookupKey, 10);
    const exactMatch = matches.find((entry) => entry.name === lookupKey);
    if (!exactMatch) {
      return {
        ok: false,
        text: `Error: Character with ID ${originalId} not found.`,
      };
    }
    if (exactMatch.kind === "group") {
      return {
        ok: false,
        text: `Error: The id pointed to a group chat, not a character.`,
      };
    }
    return { ok: true, id: exactMatch.id, name: exactMatch.name };
  }
}

async function resolveChatId(
  storage: Awaited<ReturnType<typeof getSqlStorage>>,
  characterId: string,
  context?: MCPToolCallContext,
): Promise<string | undefined> {
  let chatId =
    context?.chatTarget?.characterId === characterId
      ? context.chatTarget.chatId
      : undefined;

  if (!chatId) {
    const chats = await storage.chat.list(characterId, {
      offset: 0,
      limit: 1,
    });
    const chat = chats.at(0);
    chatId = chat?.id;
  }
  return chatId;
}

async function loadMessages(
  storage: Awaited<ReturnType<typeof getSqlStorage>>,
  chatId: string,
  offset: number,
  count: number,
): Promise<Message[]> {
  if (offset === 0) {
    const page = await storage.message.page(chatId, undefined, count);
    return page.messages;
  }
  const meta = await storage.message.page(chatId, undefined, 1);
  const before = meta.total - offset;
  if (before > 0) {
    const page = await storage.message.page(chatId, before, count);
    return page.messages;
  }
  return [];
}

function resolveLookupKey(
  id: string,
  context?: MCPToolCallContext,
): string {
  if (id) return id;
  if (context?.chatTarget?.characterId) return context.chatTarget.characterId;
  if (context?.currentChar?.chaId) return context.currentChar.chaId;
  return "";
}

function formatHistoryEntry(
  entry: Message,
  characterName: string,
): RPCToolCallContent {
  return {
    type: "text",
    text: `${entry.role === "char" ? characterName : "User"}: ${entry.data}`,
  };
}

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
    args: unknown,
    context?: MCPToolCallContext,
  ): Promise<RPCToolCallContent[] | null> {
    if (toolName === "risu-get-chat-history") {
      const obj = parseJsonObject(args) ?? {};
      return await this.getChatHistory(
        readString(obj, "id") ?? "",
        readNumber(obj, "count"),
        readNumber(obj, "offset"),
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
    const lookupKey = resolveLookupKey(id, context);

    if (!lookupKey) {
      return [
        {
          type: "text",
          text: `Error: Character with ID ${id} not found.`,
        },
      ];
    }

    const character = await lookupCharacter(storage, lookupKey, id);
    if (!character.ok) {
      return [{ type: "text", text: character.text }];
    }

    const limitedCount = Math.min(Math.max(count, 1), 100);
    const safeOffset = Math.max(offset, 0);
    const chatId = await resolveChatId(storage, character.id, context);

    if (!chatId) {
      return [
        {
          type: "text",
          text: `Error: No chat found for character ${character.name}.`,
        },
      ];
    }

    const messages = await loadMessages(
      storage,
      chatId,
      safeOffset,
      limitedCount,
    );

    // storage.message.page returns chronological order; reverse for newest-first output.
    const history = [...messages].reverse();

    const ordered = history.map((entry) =>
      formatHistoryEntry(entry, character.name),
    );

    return [
      {
        type: "text",
        text: JSON.stringify(ordered),
      },
    ];
  }
}
