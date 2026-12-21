import type {
  NodePostgresCharacterSearchResult,
  NodePostgresMessageSearchResult,
} from "../../shared/protocol/databaseApi.ts";
import type {
  CharacterFields,
  CharacterUpdate,
} from "../../shared/protocol/domain/character.ts";
import type {
  ChatFields,
  ChatFolder,
  ChatFolderUpdate,
  ChatUpdate,
} from "../../shared/protocol/domain/chat.ts";
import type {
  GroupChatFields,
  GroupChatUpdate,
} from "../../shared/protocol/domain/groupChat.ts";
import type { Message } from "../../shared/protocol/domain/database.ts";
import type { SqlCommitResult } from "../../shared/protocol/src/sqlCommit.ts";
import type {
  ISqlStorage,
  RecentChat,
  SqlCharacterListItem,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchSummary,
  SqlChatListItem,
  SqlCreateChatBranchInput,
  SqlMessagePage,
} from "../../shared/storage/src/sqlStorage.ts";
import type { ISqliteExecutor } from "./adapters/executor.ts";
import * as conversationUtils from "./utils/conversation.ts";
import { Character } from "../../shared/protocol/domain/character.ts";
import { Chat } from "../../shared/protocol/domain/chat.ts";
import { GroupChat } from "../../shared/protocol/domain/groupChat.ts";

export interface ConversationNamespaceServices {
  executor: ISqliteExecutor;
  setCurrentRevision: (revision: number) => void;
  storage: ISqlStorage;
}

function createFolderNamespace(
  services: ConversationNamespaceServices,
): ISqlStorage["chat"]["folder"] {
  const { executor, setCurrentRevision } = services;
  return {

      list: async (characterId: string): Promise<ChatFolder[]> =>
        conversationUtils.listChatFolders(executor, characterId),
      create: async (
        characterId: string,
        name: string,
        position?: number,
      ): Promise<ChatFolder> =>
        conversationUtils.createChatFolder(executor, {
          characterId,
          name,
          position,
          onRevision: setCurrentRevision,
        }),
      update: async (
        characterId: string,
        folderId: string,
        patch: ChatFolderUpdate,
      ): Promise<void> =>
        conversationUtils.updateChatFolder(executor, {
          characterId,
          folderId,
          patch,
          onRevision: setCurrentRevision,
        }),
      delete: async (characterId: string, folderId: string): Promise<void> =>
        conversationUtils.deleteChatFolder(
          executor,
          characterId,
          folderId,
          setCurrentRevision,
        ),
      move: async (
        characterId: string,
        folderId: string,
        position: number,
      ): Promise<void> =>
        conversationUtils.moveChatFolder(executor, {
          characterId,
          folderId,
          position,
          onRevision: setCurrentRevision,
        }),
  };
}

function createChatReadNamespace(
  services: ConversationNamespaceServices,
): Pick<ISqlStorage["chat"], "ref" | "load" | "read" | "readMany" | "update"> {
  const { executor, setCurrentRevision, storage } = services;
  return {

    ref: (id: string): Chat =>
      new Chat(
        id,
        (...keys) => storage.chat.read(id, ...keys),
        (patch) => storage.chat.update(id, patch),
      ),
    load: async (id: string): Promise<Chat> => {
      await conversationUtils.assertChatExists(executor, id);
      return storage.chat.ref(id);
    },
    read: async <K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>> =>
      conversationUtils.readChat(executor, id, keys),
    readMany: async <K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>> =>
      conversationUtils.readManyChats(executor, ids, keys),
    update: async (id: string, patch: ChatUpdate): Promise<void> =>
      conversationUtils.updateChat(
        executor,
        id,
        patch,
        setCurrentRevision,
      ),
  };
}

function createChatNamespace(
  services: ConversationNamespaceServices,
): ISqlStorage["chat"] {
  const { executor, setCurrentRevision, storage } = services;
  return {
    ...createChatReadNamespace(services),
    count: async (characterId: string): Promise<number> =>
      conversationUtils.countChats(executor, characterId),
    list: async (
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> =>
      conversationUtils.listChats(executor, characterId, options),
    create: async (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<Chat> => {
      const id = await conversationUtils.createChat(executor, {
        characterId,
        name,
        position,
        onRevision: setCurrentRevision,
      });
      return storage.chat.ref(id);
    },
    delete: async (id: string): Promise<void> =>
      conversationUtils.deleteChat(executor, id, setCurrentRevision),
    move: async (id: string, position: number): Promise<void> =>
      conversationUtils.moveChat(
        executor,
        id,
        position,
        setCurrentRevision,
      ),
    listRecent: async (
      limit?: number,
      activeChatId?: string,
    ): Promise<RecentChat[]> =>
      conversationUtils.listRecentChats(executor, limit, activeChatId),
    position: {
      max: async (characterId: string): Promise<number> =>
        conversationUtils.maxChatPosition(executor, characterId),
    },
    folder: createFolderNamespace(services),
  };
}

function createCharacterSearchNamespace(
  services: ConversationNamespaceServices,
): Pick<
  ISqlStorage["character"],
  "searchByTag" | "searchByName"
> {
  const { executor } = services;
  return {
    searchByTag: async (
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      conversationUtils.searchCharactersByTag(executor, tag, limit),
    searchByName: async (
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      conversationUtils.searchCharactersByName(executor, name, limit),
  };
}

function createCharacterNamespace(
  services: ConversationNamespaceServices,
): ISqlStorage["character"] {
  const { executor, setCurrentRevision, storage } = services;
  return {
    ...createCharacterSearchNamespace(services),
    count: async (): Promise<number> =>
      conversationUtils.countCharacters(executor),
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> =>
      conversationUtils.listCharacters(executor, options),
    ref: (id: string): Character =>
      new Character(
        id,
        <K extends keyof CharacterFields>(...keys: [K, ...K[]]) =>
          storage.character.read(id, ...keys),
        (patch) => storage.character.update(id, patch),
      ),
    load: async (id: string): Promise<Character> => {
      await conversationUtils.assertCharacterExists(executor, id);
      return storage.character.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<Character> => {
      const id = await conversationUtils.createCharacter(
        executor,
        name,
        setCurrentRevision,
        chaId,
      );
      return storage.character.ref(id);
    },
    read: async <K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>> =>
      conversationUtils.readCharacter(executor, id, keys),
    readMany: async <K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> =>
      conversationUtils.readManyCharacters(executor, ids, keys),
    update: async (id: string, patch: CharacterUpdate): Promise<void> =>
      conversationUtils.updateCharacter(
        executor,
        id,
        patch,
        setCurrentRevision,
      ),
    position: {
      max: async (): Promise<number> =>
        conversationUtils.maxCharacterPosition(executor),
    },
  };
}

function createGroupNamespace(
  services: ConversationNamespaceServices,
): ISqlStorage["group"] {
  const { executor, setCurrentRevision, storage } = services;
  return {

    ref: (id: string): GroupChat =>
      new GroupChat(
        id,
        <K extends keyof GroupChatFields>(...keys: [K, ...K[]]) =>
          storage.group.read(id, ...keys),
        (patch) => storage.group.update(id, patch),
      ),
    load: async (id: string): Promise<GroupChat> => {
      await conversationUtils.assertGroupExists(executor, id);
      return storage.group.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<GroupChat> => {
      const id = await conversationUtils.createGroup(
        executor,
        name,
        setCurrentRevision,
        chaId,
      );
      return storage.group.ref(id);
    },
    read: async <K extends keyof GroupChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<GroupChatFields, K>> =>
      conversationUtils.readGroup(executor, id, keys),
    readMany: async <K extends keyof GroupChatFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> =>
      conversationUtils.readManyGroups(executor, ids, keys),
    update: async (id: string, patch: GroupChatUpdate): Promise<void> =>
      conversationUtils.updateGroup(
        executor,
        id,
        patch,
        setCurrentRevision,
      ),
  };
}

function createMessageNamespace(
  services: ConversationNamespaceServices,
): ISqlStorage["message"] {
  const { executor, setCurrentRevision } = services;
  return {

    save: async (
      chatId: string,
      message: Message & { position: number },
    ): Promise<SqlCommitResult> =>
      conversationUtils.saveMessage(
        executor,
        chatId,
        message,
        setCurrentRevision,
      ),
    delete: async (
      chatId: string,
      messageId: string,
    ): Promise<SqlCommitResult> =>
      conversationUtils.deleteMessage(
        executor,
        chatId,
        messageId,
        setCurrentRevision,
      ),
    list: async (chatId: string): Promise<Message[]> =>
      conversationUtils.listMessages(executor, chatId),
    listMany: async (
      chatIds: readonly string[],
    ): Promise<Record<string, Message[]>> =>
      conversationUtils.listMessagesMany(executor, chatIds),
    page: async (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> =>
      conversationUtils.pageMessages(executor, chatId, before, limit),
    search: async (
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> =>
      conversationUtils.searchMessages(executor, query, scope, limit),
  };
}

function createBranchNamespace(
  services: ConversationNamespaceServices,
): ISqlStorage["branch"] {
  const { executor, setCurrentRevision } = services;
  return {

    list: async (chatId: string): Promise<SqlChatBranchSummary[]> =>
      conversationUtils.listChatBranches(executor, chatId),
    graph: async (chatId: string): Promise<SqlChatBranchGraphData> =>
      conversationUtils.loadChatBranchGraph(executor, chatId),
    graphPage: async (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> =>
      conversationUtils.loadChatBranchGraphPage(
        executor,
        chatId,
        offset,
        limit,
      ),
    messages: async (
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]> =>
      conversationUtils.loadBranchMessages(
        executor,
        chatId,
        branchId,
        options,
      ),
    create: async (
      input: SqlCreateChatBranchInput,
    ): Promise<SqlChatBranchSummary> =>
      conversationUtils.createChatBranch(
        executor,
        input,
        setCurrentRevision,
      ),
    activate: async (chatId: string, branchId: string): Promise<void> =>
      conversationUtils.activateChatBranch(
        executor,
        chatId,
        branchId,
        setCurrentRevision,
      ),
  };
}


export function createConversationNamespaces(
  services: ConversationNamespaceServices,
): Pick<
  ISqlStorage,
  "character" | "group" | "chat" | "message" | "branch"
> {
  return {
    character: createCharacterNamespace(services),
    group: createGroupNamespace(services),
    chat: createChatNamespace(services),
    message: createMessageNamespace(services),
    branch: createBranchNamespace(services),
  };
}
