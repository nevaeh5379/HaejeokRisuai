import { COLD_STORAGE_HEADER } from "./coldStorage.ts";
import type { JsonObject, JsonValue } from "../../protocol/json.ts";

export type CloneValue = <T>(value: T) => T;
export type IdFactory = () => string;
export type ColdStorageValueMap = ReadonlyMap<string, unknown>;

export interface CompatibilityOptions {
  cloneValue?: CloneValue;
  coldStorageHeader?: string;
  idFactory?: IdFactory;
}

type LegacyMessageLike = {
  chatId?: string;
  data?: JsonValue;
};

type LegacyBookmarkLike = {
  messageId: string;
  name?: string;
};

type LegacyBranchLike = {
  id: string;
  reason?: string;
  createdAt?: number;
  messages?: LegacyMessageLike[];
  scriptstate?: JsonValue | null;
  GLGlobalVariables?: JsonValue | null;
  useLocallySetGlobalVariables?: boolean | null;
};

type LegacyBranchStateLike = {
  activeBranchId?: string;
  baseMessageIndex: number;
  branches?: LegacyBranchLike[];
};

type LegacyChatLike = {
  id?: string;
  name?: string;
  message?: LegacyMessageLike[];
  localLore?: JsonValue[];
  hypaV2Data?: JsonValue;
  hypaV3Data?: JsonValue;
  scriptstate?: JsonValue;
  GLGlobalVariables?: JsonValue;
  useLocallySetGlobalVariables?: boolean;
  bookmarks?: Array<string | LegacyBookmarkLike>;
  bookmarkNames?: Record<string, string>;
  branch?: JsonValue;
  branchState?: LegacyBranchStateLike;
  isStreaming?: boolean;
  activeStreamingDisplayOptimizationMode?: JsonValue;
  preventMessageCompaction?: boolean;
  messagesLoaded?: boolean;
  messagesFullyLoaded?: boolean;
  messageOffset?: number;
  messageTotal?: number;
  detailsLoaded?: boolean;
};

type LegacyCharacterLike = {
  chaId?: string;
  chats?: LegacyChatLike[];
  chatPage?: number;
  coldstorage?: string;
  coldStoragedChats?: JsonValue;
  additionalAssetFolders?: JsonValue;
  additionalAssetFolderAssignments?: JsonValue;
};

type LegacyDatabaseLike = {
  characters?: LegacyCharacterLike[];
  moduleFolders?: JsonValue;
};

function isRecord(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isLegacyDatabaseLike(value: unknown): value is LegacyDatabaseLike {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLegacyCharacterLike(value: unknown): value is LegacyCharacterLike {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLegacyMessageList(value: unknown): value is LegacyMessageLike[] {
  return Array.isArray(value);
}

function randomUUID(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  throw new Error("A backup compatibility idFactory is required");
}

function defaultClone<T>(value: T): T {
  return structuredClone(value);
}

function resolveOptions(options: CompatibilityOptions = {}) {
  return {
    cloneValue: options.cloneValue ?? defaultClone,
    coldStorageHeader: options.coldStorageHeader ?? COLD_STORAGE_HEADER,
  };
}

function coldStorageValue(
  values: ColdStorageValueMap | undefined,
  key: string | undefined,
): unknown {
  if (!key || !values) return undefined;
  return values.get(key);
}

function materializeColdChat(
  source: LegacyChatLike,
  values: ColdStorageValueMap | undefined,
  options: CompatibilityOptions = {},
): LegacyChatLike {
  const { cloneValue, coldStorageHeader } = resolveOptions(options);
  const chat = cloneValue(source);
  const pointer = chat.message?.[0]?.data;
  if (typeof pointer !== "string" || !pointer.startsWith(coldStorageHeader)) {
    return chat;
  }

  const key = pointer.slice(coldStorageHeader.length);
  const stored = coldStorageValue(values, key);
  if (isLegacyMessageList(stored)) {
    chat.message = cloneValue(stored);
  } else if (isRecord(stored) && isLegacyMessageList(stored.message)) {
    chat.message = cloneValue(stored.message);
    chat.hypaV2Data = cloneValue(stored.hypaV2Data);
    chat.hypaV3Data = cloneValue(stored.hypaV3Data);
    chat.scriptstate = cloneValue(stored.scriptstate);
    chat.localLore = cloneValue(
      (Array.isArray(stored.localLore) ? stored.localLore : chat.localLore) ??
        [],
    );
  }
  return chat;
}

function materializeColdCharacterForCompatibility(
  source: LegacyCharacterLike,
  values?: ColdStorageValueMap,
  options: CompatibilityOptions = {},
): LegacyCharacterLike {
  const { cloneValue, coldStorageHeader } = resolveOptions(options);
  let base: LegacyCharacterLike = source;
  let wholeCharacterRestored = !source.coldstorage;
  const stored = coldStorageValue(values, source.coldstorage);
  if (isRecord(stored) && isLegacyCharacterLike(stored.character)) {
    const restored = stored.character;
    if (!source.chaId || restored.chaId === source.chaId) {
      base = restored;
      wholeCharacterRestored = true;
    }
  }

  const character = cloneValue(base);
  character.chats = (base.chats || []).map((chat) =>
    materializeColdChat(chat, values, options),
  );
  const unresolved = character.chats.some((chat) => {
    const firstData = chat.message?.[0]?.data;
    return typeof firstData === "string" && firstData.startsWith(coldStorageHeader);
  });
  if (wholeCharacterRestored && !unresolved) {
    delete character.coldstorage;
    delete character.coldStoragedChats;
  } else {
    if (source.coldstorage) character.coldstorage = source.coldstorage;
    if (source.coldStoragedChats) {
      character.coldStoragedChats = cloneValue(source.coldStoragedChats);
    }
  }
  return character;
}

function cloneMessagesWithFreshIds(
  messages: LegacyMessageLike[] | undefined,
  idFactory: IdFactory,
  cloneValue: CloneValue,
) {
  const cloned = cloneValue(messages || []);
  const idMap = new Map<string, string>();
  for (const message of cloned) {
    const oldId = message.chatId;
    const newId = idFactory();
    if (oldId) idMap.set(oldId, newId);
    message.chatId = newId;
  }
  return { messages: cloned, idMap };
}

function getBranchMessages(
  chat: LegacyChatLike,
  branch: LegacyBranchLike,
  cloneValue: CloneValue,
): LegacyMessageLike[] {
  const state = chat.branchState;
  if (!state || branch.id === state.activeBranchId) {
    return cloneValue(chat.message || []);
  }

  const prefix = (chat.message || []).slice(0, state.baseMessageIndex + 1);
  return [...cloneValue(prefix), ...cloneValue(branch.messages || [])];
}

function remapBookmarks(chat: LegacyChatLike, idMap: Map<string, string>) {
  if (!Array.isArray(chat.bookmarks)) return;
  const names =
    chat.bookmarkNames && typeof chat.bookmarkNames === "object"
      ? chat.bookmarkNames
      : {};

  const next: LegacyBookmarkLike[] = [];
  for (const bookmark of chat.bookmarks) {
    const oldId = typeof bookmark === "string" ? bookmark : bookmark.messageId;
    if (!oldId) continue;
    const messageId = idMap.get(oldId);
    if (!messageId) continue;

    const name = typeof bookmark === "string" ? names[oldId] : bookmark.name;
    next.push(name ? { messageId, name } : { messageId });
  }

  chat.bookmarks = next;
  delete chat.bookmarkNames;
}

function applyBranchScriptState(
  chat: LegacyChatLike,
  branch: LegacyBranchLike | undefined,
  cloneValue: CloneValue,
) {
  if (!branch || typeof branch !== "object") return;
  if (chat.branchState?.activeBranchId === branch.id) return;
  if (Object.prototype.hasOwnProperty.call(branch, "scriptstate")) {
    if (branch.scriptstate == null) delete chat.scriptstate;
    else chat.scriptstate = cloneValue(branch.scriptstate);
  }

  if (Object.prototype.hasOwnProperty.call(branch, "GLGlobalVariables")) {
    if (branch.GLGlobalVariables == null) delete chat.GLGlobalVariables;
    else chat.GLGlobalVariables = cloneValue(branch.GLGlobalVariables);
  }

  if (
    Object.prototype.hasOwnProperty.call(branch, "useLocallySetGlobalVariables")
  ) {
    if (branch.useLocallySetGlobalVariables == null) {
      delete chat.useLocallySetGlobalVariables;
    } else {
      chat.useLocallySetGlobalVariables = branch.useLocallySetGlobalVariables;
    }
  }
}

function makeStandaloneChat(
  source: LegacyChatLike,
  messages: LegacyMessageLike[],
  name: string,
  idFactory: IdFactory,
  cloneValue: CloneValue,
  branch: LegacyBranchLike | undefined,
): LegacyChatLike {
  const chat = cloneValue(source);
  const cloned = cloneMessagesWithFreshIds(messages, idFactory, cloneValue);
  chat.id = idFactory();
  chat.name = name;
  chat.message = cloned.messages;
  applyBranchScriptState(chat, branch, cloneValue);
  remapBookmarks(chat, cloned.idMap);
  delete chat.branch;
  delete chat.branchState;
  chat.isStreaming = false;
  delete chat.activeStreamingDisplayOptimizationMode;
  chat.preventMessageCompaction = false;
  chat.messagesLoaded = true;
  chat.messagesFullyLoaded = true;
  chat.messageOffset = 0;
  chat.messageTotal = chat.message.length;
  chat.detailsLoaded = true;
  return chat;
}

function expandChatBranchesForCompatibility(
  source: LegacyChatLike,
  idFactory: IdFactory = randomUUID,
  options: CompatibilityOptions = {},
) {
  const { cloneValue } = resolveOptions(options);
  const state = source.branchState;
  if (!state || !Array.isArray(state.branches) || state.branches.length <= 1) {
    const chat = cloneValue(source);
    delete chat.branch;
    delete chat.branchState;
    return { chats: [chat], activeIndex: 0 };
  }

  const ordered = [...state.branches].sort((left, right) => {
    if (left.reason === "root" && right.reason !== "root") return -1;
    if (right.reason === "root" && left.reason !== "root") return 1;
    return Number(left.createdAt || 0) - Number(right.createdAt || 0);
  });
  let branchIndex = 0;
  let rerollIndex = 0;
  const chats = ordered.map((branch) => {
    const suffix =
      branch.reason === "root"
        ? ""
        : branch.reason === "reroll"
          ? ` (Reroll ${++rerollIndex})`
          : ` (Branch ${++branchIndex})`;
    return makeStandaloneChat(
      source,
      getBranchMessages(source, branch, cloneValue),
      `${source.name || "Chat"}${suffix}`,
      idFactory,
      cloneValue,
      branch,
    );
  });
  return {
    chats,
    activeIndex: Math.max(
      0,
      ordered.findIndex((branch) => branch.id === state.activeBranchId),
    ),
  };
}

function expandCharacterBranchesForCompatibility(
  source: LegacyCharacterLike,
  idFactory: IdFactory = randomUUID,
  coldStorageValues?: ColdStorageValueMap,
  options: CompatibilityOptions = {},
): LegacyCharacterLike {
  const { cloneValue } = resolveOptions(options);
  const materialized = materializeColdCharacterForCompatibility(
    source,
    coldStorageValues,
    options,
  );
  const character = cloneValue(materialized);
  const nextChats: LegacyChatLike[] = [];
  let nextChatPage = 0;
  const sourceChats = Array.isArray(materialized.chats)
    ? materialized.chats
    : [];
  for (let index = 0; index < sourceChats.length; index++) {
    const expanded = expandChatBranchesForCompatibility(
      sourceChats[index],
      idFactory,
      options,
    );
    if (index === Number(materialized.chatPage || 0)) {
      nextChatPage = nextChats.length + expanded.activeIndex;
    }

    nextChats.push(...expanded.chats);
  }
  character.chats = nextChats;
  character.chatPage = Math.min(
    Math.max(0, nextChatPage),
    Math.max(0, nextChats.length - 1),
  );
  return character;
}

function expandCharactersForCompatibility(
  characters: LegacyCharacterLike[],
  idFactory: IdFactory = randomUUID,
  coldStorageValues?: ColdStorageValueMap,
  options: CompatibilityOptions = {},
): LegacyCharacterLike[] {
  return characters.map((character) =>
    expandCharacterBranchesForCompatibility(
      character,
      idFactory,
      coldStorageValues,
      options,
    ),
  );
}

function makeLegacyCompatibleDatabase<T>(
  database: T,
  coldStorageValues: ColdStorageValueMap = new Map(),
  options: CompatibilityOptions = {},
): T {
  if (!isLegacyDatabaseLike(database)) return database;
  const db = database;
  const portable = { ...db };
  if (Array.isArray(portable.characters)) {
    portable.characters = expandCharactersForCompatibility(
      portable.characters,
      options.idFactory || randomUUID,
      coldStorageValues,
      options,
    ).map((character) => {
      delete character.additionalAssetFolders;
      delete character.additionalAssetFolderAssignments;
      return character;
    });
  }

  delete portable.moduleFolders;
  return portable;
}

export type { LegacyCharacterLike, LegacyChatLike, LegacyMessageLike };

export {
  COLD_STORAGE_HEADER,
  materializeColdCharacterForCompatibility,
  expandChatBranchesForCompatibility,
  expandCharacterBranchesForCompatibility,
  expandCharactersForCompatibility,
  makeLegacyCompatibleDatabase,
};
