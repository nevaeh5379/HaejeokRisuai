import type { Message } from "../../shared/protocol/domain/database.ts";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type { ChatFields } from "../../shared/protocol/domain/chat.ts";
import type { OpenAIChat } from "../../shared/chat/types.ts";
import type { StoredMessageRelated } from "./messageRelationSchemas.ts";
import type {
  CharacterAttributeRow,
  CharacterAssetRow,
  CharacterBiasRow,
  CharacterChatFolderRow,
  CharacterCoreRow,
  CharacterEmotionRow,
  CharacterGreetingRow,
  CharacterGroupMemberRow,
  CharacterLoreRow,
  CharacterModuleRow,
  CharacterScriptRow,
  CharacterSdRow,
  CharacterTagRow,
  ChatAttributeRow,
  ChatBookmarkRow,
  ChatCoreRow,
  ChatLoreRow,
  ChatMemoryRow,
  ChatModuleRow,
  ChatScriptStateRow,
  ChatSuggestionRow,
  MessageAttributeRow,
  MessageCoreRow,
  MessageGenerationRow,
  MessagePromptInfoRow,
  MessagePromptItemRow,
  MessagePromptToggleRow,
} from "./relationalRows.ts";

type RowGroups<TRow> = Map<string, TRow[]>;

type CharacterRelationRows = {
  attributes: readonly CharacterAttributeRow[];
  tags: readonly CharacterTagRow[];
  greetings: readonly CharacterGreetingRow[];
  biases: readonly CharacterBiasRow[];
  emotions: readonly CharacterEmotionRow[];
  modules: readonly CharacterModuleRow[];
  groupMembers: readonly CharacterGroupMemberRow[];
  chatFolders: readonly CharacterChatFolderRow[];
  scripts: readonly CharacterScriptRow[];
  sdData: readonly CharacterSdRow[];
  assets: readonly CharacterAssetRow[];
  lore: readonly CharacterLoreRow[];
};

type CharacterRowGroups = {
  [K in keyof CharacterRelationRows]: RowGroups<CharacterRelationRows[K][number]>;
};

type ChatRelationRows = {
  attributes: readonly ChatAttributeRow[];
  suggestions: readonly ChatSuggestionRow[];
  modules: readonly ChatModuleRow[];
  scriptState: readonly ChatScriptStateRow[];
  bookmarks: readonly ChatBookmarkRow[];
  memory: readonly ChatMemoryRow[];
  lore: readonly ChatLoreRow[];
};

type ChatRowGroups = {
  [K in keyof ChatRelationRows]: RowGroups<ChatRelationRows[K][number]>;
};

type MessageRelationRows = {
  attributes: readonly MessageAttributeRow[];
  generations: readonly MessageGenerationRow[];
  promptInfos: readonly MessagePromptInfoRow[];
  promptToggles: readonly MessagePromptToggleRow[];
  promptItems: readonly MessagePromptItemRow[];
};

type MessageRowGroups = {
  attributes: Map<string, MessageAttributeRow[]>;
  generation: Map<string, MessageGenerationRow>;
  promptInfo: Map<string, MessagePromptInfoRow>;
  promptToggles: Map<string, MessagePromptToggleRow[]>;
  promptItems: Map<string, MessagePromptItemRow[]>;
};

type SnapshotMessageRow = Omit<MessageCoreRow, "content_binary"> & { content_binary: Uint8Array | null };

type RebuiltMessageRow = {
  chatId: string;
  illustrations: Message["illustrations"];
  role: "user" | "char";
  data: string;
  saying?: string;
  time?: number;
  generationInfo?: Message["generationInfo"];
  promptInfo?: Omit<NonNullable<Message["promptInfo"]>, "promptToggles"> & {
    promptToggles?: { key: string; value: string | null }[];
    promptText?: OpenAIChat[];
  };
  name?: string;
  otherUser?: boolean;
  disabled?: false | true | "allBefore";
  isComment?: boolean;
};

type RebuiltChatRow = ChatFields & {
  message: RebuiltMessageRow[];
  messagesLoaded?: boolean;
  messagesFullyLoaded?: boolean;
  detailsLoaded?: boolean;
};

type RebuiltCharacterRow = {
  chaId?: string;
  name?: string;
  type?: "character" | "group";
  detailsLoaded?: boolean;
};

type CharacterRelatedRows = {
  [K in keyof CharacterRelationRows]: CharacterRelationRows[K][number][];
} & { chats: RebuiltChatRow[] };

export type ChatRelatedRows = {
  [K in keyof ChatRelationRows]: ChatRelationRows[K][number][];
} & { messages: RebuiltMessageRow[] };

type MessageRelatedRows = StoredMessageRelated;

/** Rebuilds one message, chat, or character row from its related rows. */
type RebuildCharacter = (
  row: CharacterCoreRow,
  related: CharacterRelatedRows,
  options?: { shallow: boolean },
) => RebuiltCharacterRow;

type RebuildChat = (
  row: ChatCoreRow,
  related: ChatRelatedRows,
) => RebuiltChatRow;

type RebuildMessage = (
  row: SnapshotMessageRow,
  related: MessageRelatedRows,
) => RebuiltMessageRow;

/** Database snapshot assembled by the relational graph rebuild. */
type DatabaseGraphSnapshot = Omit<Partial<Database>, "characters"> & {
  characters?: RebuiltCharacterRow[];
};

interface RebuildDatabaseGraphOptions {
  database: DatabaseGraphSnapshot;
  characters: readonly CharacterCoreRow[];
  chats: readonly ChatCoreRow[];
  messages?: readonly SnapshotMessageRow[];
  characterRelations: CharacterRowGroups;
  chatRelations: ChatRowGroups;
  messageRelations?: MessageRowGroups | null;
  rebuildCharacter: RebuildCharacter;
  rebuildChat: RebuildChat;
  rebuildMessage: RebuildMessage;
  shallow?: boolean;
}

function rowsOfOwner<TRow>(groups: RowGroups<TRow>, id: string): TRow[] {
  return groups.get(id) ?? [];
}

function messageRelatedRows(
  relations: MessageRowGroups,
  key: string,
): MessageRelatedRows {
  const generation = relations.generation.get(key) ?? null;
  const promptInfo = relations.promptInfo.get(key) ?? null;
  return {
    attributes: (relations.attributes.get(key) ?? []).map((row) =>
      row.key === "illustrations"
        ? { key: row.key, value: row.value }
        : { key: row.key, value: row.value },
    ),
    generation: generation
      ? {
          model: generation.model,
          generation_id: generation.generation_id,
          input_tokens: generation.input_tokens,
          output_tokens: generation.output_tokens,
          max_context: generation.max_context,
          stage1_time: generation.stage1_time,
          stage2_time: generation.stage2_time,
          stage3_time: generation.stage3_time,
          stage4_time: generation.stage4_time,
        }
      : null,
    promptInfo: promptInfo ? { prompt_name: promptInfo.prompt_name } : null,
    promptToggles: (relations.promptToggles.get(key) ?? []).map((row) => ({
      toggle_key: row.toggle_key,
      toggle_value: row.toggle_value,
    })),
    promptItems: (relations.promptItems.get(key) ?? []).map((row) => ({
      payload: row.payload,
    })),
  };
}

function buildMessagesByChat(
  messages: readonly SnapshotMessageRow[],
  messageRelations: MessageRowGroups | null,
  shallow: boolean,
  rebuildMessage: RebuildMessage,
): Map<string, RebuiltMessageRow[]> {
  const result = new Map<string, RebuiltMessageRow[]>();
  if (shallow || !messageRelations) return result;
  for (const row of messages) {
    const key = `${row.chat_id}\0${row.id}`;
    const items = result.get(row.chat_id) || [];
    items.push(rebuildMessage(row, messageRelatedRows(messageRelations, key)));
    result.set(row.chat_id, items);
  }
  return result;
}

function characterRelatedRows(
  row: CharacterCoreRow,
  groups: CharacterRowGroups,
  chats: RebuiltChatRow[],
): CharacterRelatedRows {
  return {
    attributes: rowsOfOwner(groups.attributes, row.id),
    tags: rowsOfOwner(groups.tags, row.id),
    greetings: rowsOfOwner(groups.greetings, row.id),
    biases: rowsOfOwner(groups.biases, row.id),
    emotions: rowsOfOwner(groups.emotions, row.id),
    modules: rowsOfOwner(groups.modules, row.id),
    groupMembers: rowsOfOwner(groups.groupMembers, row.id),
    chatFolders: rowsOfOwner(groups.chatFolders, row.id),
    scripts: rowsOfOwner(groups.scripts, row.id),
    sdData: rowsOfOwner(groups.sdData, row.id),
    assets: rowsOfOwner(groups.assets, row.id),
    lore: rowsOfOwner(groups.lore, row.id),
    chats,
  };
}

function chatRelatedRows(
  row: ChatCoreRow,
  groups: ChatRowGroups,
  messages: RebuiltMessageRow[],
): ChatRelatedRows {
  return {
    attributes: rowsOfOwner(groups.attributes, row.id),
    suggestions: rowsOfOwner(groups.suggestions, row.id),
    modules: rowsOfOwner(groups.modules, row.id),
    scriptState: rowsOfOwner(groups.scriptState, row.id),
    bookmarks: rowsOfOwner(groups.bookmarks, row.id),
    memory: rowsOfOwner(groups.memory, row.id),
    lore: rowsOfOwner(groups.lore, row.id),
    messages,
  };
}

interface ChatGraphBuild {
  chats: readonly ChatCoreRow[];
  messagesByChat: Map<string, RebuiltMessageRow[]>;
  relations: ChatRowGroups;
  rebuild: RebuildChat;
  shallow: boolean;
}

interface CharacterGraphBuild {
  characters: readonly CharacterCoreRow[];
  chatsByCharacter: Map<string, RebuiltChatRow[]>;
  relations: CharacterRowGroups;
  rebuild: RebuildCharacter;
  shallow: boolean;
}

function buildChatsByCharacter(
  build: ChatGraphBuild,
): Map<string, RebuiltChatRow[]> {
  const result = new Map<string, RebuiltChatRow[]>();
  for (const row of build.chats) {
    const related = chatRelatedRows(
      row,
      build.relations,
      build.messagesByChat.get(row.id) ?? [],
    );
    const rebuilt = build.rebuild(row, related);
    rebuilt.messagesLoaded = !build.shallow;
    rebuilt.detailsLoaded = !build.shallow;
    const items = result.get(row.character_id) ?? [];
    items.push(rebuilt);
    result.set(row.character_id, items);
  }
  return result;
}

function buildCharacterRows(
  build: CharacterGraphBuild,
): RebuiltCharacterRow[] {
  return build.characters.map((row) => {
    const related = characterRelatedRows(
      row,
      build.relations,
      build.chatsByCharacter.get(row.id) ?? [],
    );
    const rebuilt = build.rebuild(row, related, { shallow: build.shallow });
    rebuilt.detailsLoaded = !build.shallow;
    return rebuilt;
  });
}

/** Reassembles normalized relational rows into the application database graph. */
function rebuildDatabaseGraph(
  options: RebuildDatabaseGraphOptions,
): DatabaseGraphSnapshot {
  const {
    database,
    characters,
    chats,
    messages = [],
    characterRelations,
    chatRelations,
    messageRelations = null,
    rebuildCharacter,
    rebuildChat,
    rebuildMessage,
    shallow = false,
  } = options;
  const messagesByChat = buildMessagesByChat(
    messages,
    messageRelations,
    shallow,
    rebuildMessage,
  );
  const chatsByCharacter = buildChatsByCharacter({
    chats,
    messagesByChat,
    relations: chatRelations,
    rebuild: rebuildChat,
    shallow,
  });
  database.characters = buildCharacterRows({
    characters,
    chatsByCharacter,
    relations: characterRelations,
    rebuild: rebuildCharacter,
    shallow,
  });
  return database;
}

export { rebuildDatabaseGraph };
export type {
  CharacterRowGroups,
  CharacterRelationRows,
  ChatRowGroups,
  ChatRelationRows,
  DatabaseGraphSnapshot,
  MessageRowGroups,
  MessageRelationRows,
};
