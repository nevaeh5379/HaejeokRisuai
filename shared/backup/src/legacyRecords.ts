import settings from "../../protocol/settings.ts";
import {
  preparePortableDatabaseForBranchRestore,
  type PortableBranchGraph,
} from "./portableBranches.ts";

const LEGACY_PERSONA_MIRROR_KEYS = new Set<string>(
  settings.LEGACY_PERSONA_MIRROR_KEYS,
);

export type LegacyBackupSqlRecord =
  | {
      type: "author-note";
      data: {
        id: string;
        name: string;
        content: string;
        contentHash: string;
        updatedAt: number;
      };
    }
  | { type: "author-note-settings"; allowScriptWrite: boolean }
  | { type: "meta"; formatVersion: 1; revision: number }
  | { type: "setting"; key: string; value: unknown }
  | { type: "plugin-storage"; key: string; value: unknown }
  | {
      type: "plugin";
      position: number;
      id: string;
      data: unknown;
      script: string;
    }
  | { type: "module"; position: number; id: string; data: unknown }
  | { type: "preset"; position: number; id: string; data: unknown }
  | { type: "character"; position: number; id: string; data: unknown }
  | {
      type: "chat";
      characterId: string;
      position: number;
      id: string;
      data: unknown;
    }
  | { type: "branch"; chatId: string; data: unknown }
  | { type: "active-branch"; chatId: string; branchId: string }
  | {
      type: "message";
      chatId: string;
      id: string;
      position: number;
      parentMessageId?: string;
      originBranchId: string;
      data: unknown;
    };

export interface LegacyBackupRecordOptions {
  sourceRevision?: number;
  idFactory?: () => string;
}

/** Message-shaped row embedded in a chat record. */
interface LegacyMessageRecord {
  chatId?: string;
  position?: number;
  originBranchId?: string;
  parentMessageId?: string;
}

/** Chat-shaped row embedded in a character record. */
interface LegacyChatRecord {
  id?: string;
  message?: LegacyMessageRecord[];
  messagesLoaded?: boolean;
  messagesFullyLoaded?: boolean;
  detailsLoaded?: boolean;
}

/** Character-shaped row of the source database. */
interface LegacyCharacterRecord {
  chaId?: string;
  chats?: LegacyChatRecord[];
  detailsLoaded?: boolean;
}

/** Link row of a portable branch graph (position is added at runtime). */
type LegacyGraphLink = PortableBranchGraph["links"][number] & {
  position?: number;
};

/** Author note row of the source database. */
interface LegacyAuthorNoteRecord {
  id: string;
  name: string;
  content: string;
  contentHash: string;
  updatedAt: number;
}

/** Portable database subset consumed by legacy record conversion. */
export interface LegacyBackupSourceDatabase {
  characters?: LegacyCharacterRecord[];
  botPresets?: Array<{ id?: string }>;
  botPresetsId?: number | string;
  globalAuthorNotes?: LegacyAuthorNoteRecord[];
  globalAuthorNoteSettings?: { allowScriptWrite?: boolean };
  pluginCustomStorage?: object;
  modules?: Array<{ id?: string }>;
  moduleIntergration?: string;
}

function defaultIdFactory(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }

  throw new Error("Legacy backup record conversion requires an idFactory");
}

function characterData(character: LegacyCharacterRecord) {
  const {
    chats: _chats,
    chaId: _chaId,
    detailsLoaded: _detailsLoaded,
    ...data
  } = character;
  return data;
}

function chatData(chat: LegacyChatRecord) {
  const {
    message: _message,
    id: _id,
    messagesLoaded: _messagesLoaded,
    messagesFullyLoaded: _messagesFullyLoaded,
    detailsLoaded: _detailsLoaded,
    ...data
  } = chat;
  return data;
}

function messageData(message: LegacyMessageRecord) {
  const { chatId: _id, ...data } = message;
  return data;
}

function uniqueMessageIds(
  messages: LegacyMessageRecord[],
  idFactory: () => string,
): string[] {
  const seen = new Set<string>();
  return messages.map((message) => {
    let id =
      typeof message.chatId === "string" && message.chatId.length > 0
        ? message.chatId
        : idFactory();
    while (seen.has(id)) id = idFactory();
    seen.add(id);
    message.chatId = id;
    return id;
  });
}

function sourceRoot(graph: PortableBranchGraph) {
  const ids = new Set(graph.branches.map((branch) => branch.id));
  return (
    graph.branches.find((branch) => branch.reason === "root") ??
    graph.branches.find(
      (branch) => !branch.parentBranchId || !ids.has(branch.parentBranchId),
    ) ??
    graph.branches[0]
  );
}

function* graphRecords(
  chatId: string,
  graph: PortableBranchGraph,
  idFactory: () => string,
): Generator<LegacyBackupSqlRecord> {
  const branches = Array.isArray(graph.branches) ? graph.branches : [];
  const root = sourceRoot(graph);
  if (branches.length === 0) return;

  for (const branch of branches) {
    yield {
      type: "branch",
      chatId,
      data: {
        ...branch,
        chatId,
      },
    };
  }

  const activeBranchId =
    graph.activeBranchId &&
    branches.some((branch) => branch.id === graph.activeBranchId)
      ? graph.activeBranchId
      : root.id;
  yield { type: "active-branch", chatId, branchId: activeBranchId };

  const links = new Map<string, LegacyGraphLink>(
    graph.links.map((link) => [link.messageId, link]),
  );
  const messages = Array.isArray(graph.messages) ? graph.messages : [];
  const messageIds = uniqueMessageIds(messages, idFactory);

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    const id = messageIds[index];
    const link = links.get(id);
    const originBranchId =
      typeof link?.originBranchId === "string" &&
      branches.some((branch) => branch.id === link.originBranchId)
        ? link.originBranchId
        : root.id;
    const linkPosition = link?.position;
    const position =
      Number.isSafeInteger(linkPosition) && Number(linkPosition) >= 0
        ? Number(linkPosition)
        : index;
    yield {
      type: "message",
      chatId,
      id,
      position,
      ...(typeof link?.parentMessageId === "string"
        ? { parentMessageId: link.parentMessageId }
        : {}),
      originBranchId,
      data: messageData(message),
    };
  }
}

function* linearChatRecords(
  chatId: string,
  messages: LegacyMessageRecord[],
  idFactory: () => string,
): Generator<LegacyBackupSqlRecord> {
  const ids = uniqueMessageIds(messages, idFactory);
  const rootId = "root";
  yield {
    type: "branch",
    chatId,
    data: {
      id: rootId,
      chatId,
      reason: "root",
      createdAt: 0,
      ...(ids.length > 0 ? { headMessageId: ids[ids.length - 1] } : {}),
    },
  };
  yield { type: "active-branch", chatId, branchId: rootId };

  for (let position = 0; position < messages.length; position++) {
    yield {
      type: "message",
      chatId,
      id: ids[position],
      position,
      ...(position > 0 ? { parentMessageId: ids[position - 1] } : {}),
      originBranchId: rootId,
      data: messageData(messages[position]),
    };
  }
}

export function* iterateLegacyBackupSqlRecords(
  source: LegacyBackupSourceDatabase,
  options: LegacyBackupRecordOptions = {},
): Generator<LegacyBackupSqlRecord> {
  if (typeof source !== "object" || Array.isArray(source)) {
    throw new TypeError("Legacy backup database must be an object");
  }

  const idFactory = options.idFactory ?? defaultIdFactory;
  const sourceRevision = Math.max(
    0,
    Number.isSafeInteger(options.sourceRevision)
      ? Number(options.sourceRevision)
      : 0,
  );

  const { database, branchGraphs } = preparePortableDatabaseForBranchRestore(
    source,
  );

  const presets = Array.isArray(database.botPresets) ? database.botPresets : [];
  const presetIds = presets.map(() => idFactory());
  const activePresetIndex =
    presets.length > 0
      ? Math.max(
          0,
          Math.min(Number(database.botPresetsId) || 0, presets.length - 1),
        )
      : -1;

  yield { type: "meta", formatVersion: 1, revision: sourceRevision };

  const excludedSettings = new Set([
    "characters",
    "globalAuthorNotes",
    "globalAuthorNoteSettings",
    "modules",
    "botPresets",
    "botPresetsId",
    "pluginCustomStorage",
    "isSql",
  ]);
  for (const [key, value] of Object.entries(database)) {
    if (
      excludedSettings.has(key) ||
      LEGACY_PERSONA_MIRROR_KEYS.has(key) ||
      value === undefined ||
      typeof value === "function"
    ) {
      continue;
    }

    if (key === "activeBotPresetId" && presets.length > 0) continue;
    yield { type: "setting", key, value };
  }
  if (presets.length > 0) {
    yield {
      type: "setting",
      key: "activeBotPresetId",
      value: presetIds[activePresetIndex],
    };
  }

  for (const data of database.globalAuthorNotes ?? []) {
    yield { type: "author-note", data };
  }
  yield {
    type: "author-note-settings",
    allowScriptWrite:
      database.globalAuthorNoteSettings?.allowScriptWrite ?? false,
  };

  const pluginStorage =
    database.pluginCustomStorage &&
    typeof database.pluginCustomStorage === "object" &&
    !Array.isArray(database.pluginCustomStorage)
      ? database.pluginCustomStorage
      : {};
  for (const [key, value] of Object.entries(pluginStorage)) {
    yield { type: "plugin-storage", key, value };
  }

  const modules = Array.isArray(database.modules) ? database.modules : [];
  for (let position = 0; position < modules.length; position++) {
    const module = modules[position];
    const id =
      typeof module.id === "string" && module.id.length > 0
        ? module.id
        : idFactory();
    module.id = id;
    yield { type: "module", position, id, data: module };
  }

  for (let position = 0; position < presets.length; position++) {
    const data =
      position === activePresetIndex &&
      typeof database.moduleIntergration === "string"
        ? {
            ...presets[position],
            moduleIntergration: database.moduleIntergration,
          }
        : presets[position];
    yield {
      type: "preset",
      position,
      id: presetIds[position],
      data,
    };
  }

  const characters = Array.isArray(database.characters)
    ? database.characters
    : [];
  for (
    let characterPosition = 0;
    characterPosition < characters.length;
    characterPosition++
  ) {
    const character = characters[characterPosition];
    const characterId =
      typeof character.chaId === "string" && character.chaId.length > 0
        ? character.chaId
        : idFactory();
    character.chaId = characterId;

    yield {
      type: "character",
      position: characterPosition,
      id: characterId,
      data: characterData(character),
    };

    const chats = Array.isArray(character.chats) ? character.chats : [];
    for (let chatPosition = 0; chatPosition < chats.length; chatPosition++) {
      const chat = chats[chatPosition];
      const chatId =
        typeof chat.id === "string" && chat.id.length > 0
          ? chat.id
          : idFactory();
      chat.id = chatId;

      yield {
        type: "chat",
        characterId,
        position: chatPosition,
        id: chatId,
        data: chatData(chat),
      };

      const graph = Object.hasOwn(branchGraphs, chatId)
        ? branchGraphs[chatId]
        : undefined;
      if (graph && Array.isArray(graph.branches) && graph.branches.length > 0) {
        yield* graphRecords(chatId, graph, idFactory);
      } else {
        const messages = Array.isArray(chat.message) ? chat.message : [];
        yield* linearChatRecords(chatId, messages, idFactory);
      }
    }
  }
}
