import { restoreRecordSchema, type RestoreRecord } from "../../../protocol/domain/restoreRecord.ts";
import settings from "../../../protocol/settings.ts";
import {
  preparePortableDatabaseForBranchRestore,
  type PortableBranchGraph,
  type PortableBranchGraphMap,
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
  | { type: "plugin-storage"; key: string; value: string }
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
  messageOffset?: number;
  messageTotal?: number;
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
  botPresets?: Array<{ id?: string; name?: string }>;
  botPresetsId?: number | string;
  globalAuthorNotes?: LegacyAuthorNoteRecord[];
  globalAuthorNoteSettings?: { allowScriptWrite?: boolean };
  pluginCustomStorage?: object;
  modules?: Array<{ id?: string; name?: string }>;
  moduleIntergration?: string;
}

function defaultIdFactory(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }

  throw new Error("Legacy backup record conversion requires an idFactory");
}

function characterData(character: LegacyCharacterRecord): object {
  const data = { ...character };
  delete data.chats;
  delete data.chaId;
  delete data.detailsLoaded;
  return data;
}

function chatData(chat: LegacyChatRecord): object {
  const data = { ...chat };
  delete data.message;
  delete data.id;
  delete data.messagesLoaded;
  delete data.messagesFullyLoaded;
  delete data.messageOffset;
  delete data.messageTotal;
  delete data.detailsLoaded;
  return data;
}

function messageData(message: LegacyMessageRecord): object {
  const data = { ...message };
  delete data.chatId;
  return data;
}

function resolveId(value: string | undefined, idFactory: () => string): string {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  return idFactory();
}

function uniqueMessageIds(
  messages: LegacyMessageRecord[],
  idFactory: () => string,
): string[] {
  const seen = new Set<string>();
  return messages.map((message) => {
    let id = resolveId(message.chatId, idFactory);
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

function* branchRecords(
  chatId: string,
  graph: PortableBranchGraph,
): Generator<LegacyBackupSqlRecord> {
  for (const branch of graph.branches) {
    yield {
      type: "branch",
      chatId,
      data: {
        ...branch,
        chatId,
      },
    };
  }
}

function resolveActiveBranchId(
  graph: PortableBranchGraph,
  branches: PortableBranchGraph["branches"],
  rootId: string,
): string {
  if (graph.activeBranchId && branches.some((b) => b.id === graph.activeBranchId)) {
    return graph.activeBranchId;
  }
  return rootId;
}

function resolveOriginBranchId(
  link: LegacyGraphLink | undefined,
  branches: PortableBranchGraph["branches"],
  rootId: string,
): string {
  if (
    typeof link?.originBranchId === "string" &&
    branches.some((branch) => branch.id === link.originBranchId)
  ) {
    return link.originBranchId;
  }
  return rootId;
}

function resolveMessagePosition(
  linkPosition: number | undefined,
  fallback: number,
): number {
  if (linkPosition !== undefined && Number.isSafeInteger(linkPosition) && linkPosition >= 0) {
    return linkPosition;
  }
  return fallback;
}

interface MessageRecordContext {
  chatId: string;
  links: Map<string, LegacyGraphLink>;
  branches: PortableBranchGraph["branches"];
  rootId: string;
  messages: LegacyMessageRecord[];
  idFactory: () => string;
}

function* messageRecords(
  context: MessageRecordContext,
): Generator<LegacyBackupSqlRecord> {
  const { links, branches, rootId, messages, idFactory } = context;
  const messageIds = uniqueMessageIds(messages, idFactory);
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    const id = messageIds[index];
    const link = links.get(id);
    const parentMessageId =
      typeof link?.parentMessageId === "string"
        ? { parentMessageId: link.parentMessageId }
        : {};
    yield {
      type: "message",
      chatId: context.chatId,
      id,
      position: resolveMessagePosition(link?.position, index),
      ...parentMessageId,
      originBranchId: resolveOriginBranchId(link, branches, rootId),
      data: messageData(message),
    };
  }
}

function* graphRecords(
  chatId: string,
  graph: PortableBranchGraph,
  idFactory: () => string,
): Generator<LegacyBackupSqlRecord> {
  const branches = Array.isArray(graph.branches) ? graph.branches : [];
  if (branches.length === 0) return;

  const root = sourceRoot(graph);
  yield* branchRecords(chatId, graph);
  yield {
    type: "active-branch",
    chatId,
    branchId: resolveActiveBranchId(graph, branches, root.id),
  };

  const messages = Array.isArray(graph.messages) ? graph.messages : [];
  yield* messageRecords({
    chatId,
    links: new Map(graph.links.map((link) => [link.messageId, link])),
    branches,
    rootId: root.id,
    messages,
    idFactory,
  });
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

function* chatMessageRecords(
  chatId: string,
  chat: LegacyChatRecord,
  graph: PortableBranchGraph | undefined,
  idFactory: () => string,
): Generator<LegacyBackupSqlRecord> {
  if (graph && Array.isArray(graph.branches) && graph.branches.length > 0) {
    yield* graphRecords(chatId, graph, idFactory);
    return;
  }
  const messages = Array.isArray(chat.message) ? chat.message : [];
  yield* linearChatRecords(chatId, messages, idFactory);
}

function* characterRecords(
  characters: LegacyCharacterRecord[],
  branchGraphs: PortableBranchGraphMap,
  idFactory: () => string,
): Generator<LegacyBackupSqlRecord> {
  for (let characterPosition = 0; characterPosition < characters.length; characterPosition++) {
    const character = characters[characterPosition];
    const characterId = resolveId(character.chaId, idFactory);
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
      const chatId = resolveId(chat.id, idFactory);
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
      yield* chatMessageRecords(chatId, chat, graph, idFactory);
    }
  }
}

function isSkippedSetting(
  key: string,
  value: unknown,
  presets: Array<{ id?: string; name?: string }>,
): boolean {
  if (
    EXCLUDED_SETTING_KEYS.has(key) ||
    LEGACY_PERSONA_MIRROR_KEYS.has(key) ||
    value === undefined ||
    typeof value === "function"
  ) {
    return true;
  }
  return key === "activeBotPresetId" && presets.length > 0;
}

function* settingRecords(
  database: LegacyBackupSourceDatabase,
  presets: Array<{ id?: string; name?: string }>,
  presetIds: string[],
  activePresetIndex: number,
): Generator<LegacyBackupSqlRecord> {
  for (const [key, value] of Object.entries(database)) {
    if (isSkippedSetting(key, value, presets)) continue;
    yield { type: "setting", key, value };
  }
  if (presets.length === 0) return;
  yield {
    type: "setting",
    key: "activeBotPresetId",
    value: presetIds[activePresetIndex],
  };
}

function* authorNoteRecords(
  database: LegacyBackupSourceDatabase,
): Generator<LegacyBackupSqlRecord> {
  for (const data of database.globalAuthorNotes ?? []) {
    yield { type: "author-note", data };
  }
  yield {
    type: "author-note-settings",
    allowScriptWrite:
      database.globalAuthorNoteSettings?.allowScriptWrite ?? false,
  };
}

function pluginStorageObject(database: LegacyBackupSourceDatabase): object {
  const storage = database.pluginCustomStorage;
  if (storage && typeof storage === "object" && !Array.isArray(storage)) {
    return storage;
  }
  return {};
}

function* pluginStorageRecords(
  database: LegacyBackupSourceDatabase,
): Generator<LegacyBackupSqlRecord> {
  for (const [key, value] of Object.entries(pluginStorageObject(database))) {
    if (value === undefined) continue;
    yield {
      type: "plugin-storage",
      key,
      value: typeof value === "string" ? value : JSON.stringify(value),
    };
  }
}

function* moduleRecords(
  database: LegacyBackupSourceDatabase,
  idFactory: () => string,
): Generator<LegacyBackupSqlRecord> {
  const modules = Array.isArray(database.modules) ? database.modules : [];
  for (let position = 0; position < modules.length; position++) {
    const module = modules[position];
    const id = resolveId(module.id, idFactory);
    module.id = id;
    yield { type: "module", position, id, data: module };
  }
}

function presetData(
  database: LegacyBackupSourceDatabase,
  presets: Array<{ id?: string; name?: string }>,
  position: number,
  activePresetIndex: number,
): object {
  if (
    position === activePresetIndex &&
    typeof database.moduleIntergration === "string"
  ) {
    return { ...presets[position], moduleIntergration: database.moduleIntergration };
  }
  return presets[position];
}

function* presetRecords(
  database: LegacyBackupSourceDatabase,
  presets: Array<{ id?: string; name?: string }>,
  presetIds: string[],
  activePresetIndex: number,
): Generator<LegacyBackupSqlRecord> {
  for (let position = 0; position < presets.length; position++) {
    yield {
      type: "preset",
      position,
      id: presetIds[position],
      data: presetData(database, presets, position, activePresetIndex),
    };
  }
}

const EXCLUDED_SETTING_KEYS = new Set([
  "characters",
  "globalAuthorNotes",
  "globalAuthorNoteSettings",
  "modules",
  "botPresets",
  "botPresetsId",
  "pluginCustomStorage",
  "isSql",
]);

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
  const presetIds = presets.map(preset => resolveId(preset.id, idFactory));
  const activePresetIndex =
    presets.length > 0
      ? Math.max(
          0,
          Math.min(Number(database.botPresetsId) || 0, presets.length - 1),
        )
      : -1;

  yield { type: "meta", formatVersion: 1, revision: sourceRevision };

  yield* settingRecords(database, presets, presetIds, activePresetIndex);
  yield* authorNoteRecords(database);
  yield* pluginStorageRecords(database);
  yield* moduleRecords(database, idFactory);
  yield* presetRecords(database, presets, presetIds, activePresetIndex);

  const characters = Array.isArray(database.characters)
    ? database.characters
    : [];
  yield* characterRecords(characters, branchGraphs, idFactory);
}
/** Validates a bounded legacy batch before staging it for replacement. 교체를 위해 스테이징하기 전에 크기가 제한된 레거시 배치를 검증한다. */
export function parseLegacyRestoreBatch(records: readonly LegacyBackupSqlRecord[]): RestoreRecord[] {
  return records.map(record => restoreRecordSchema.parse(record));
}
