import type { Illustration } from "../../../protocol/src/illustration.ts";
import type { OpenAIChat } from "../../../chat/types.ts";
import type { SerializableHypaV2Data } from "../../../protocol/domain/hypaV2Data.ts";
import type { SerializableHypaV3Data } from "../../../protocol/domain/hypaV3Data.ts";
import type { ModuleFolder } from "../../../protocol/domain/modules.ts";
import type { StreamingDisplayOptimizationMode } from "../../../protocol/domain/legacy/chat.ts";
import type { ChatBranchInfo } from "../../../protocol/domain/databaseRecords.ts";
import { COLD_STORAGE_HEADER } from "./coldStorage.ts";

export type CloneValue = <T>(value: T) => T;
export type IdFactory = () => string;

type ScriptStateRecord = Record<string, string | number | boolean | null>;

/** Legacy generation metadata carried by a compatibility message. */
export interface LegacyMessageGenerationInfo {
  model?: string | null;
  generationId?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  maxContext?: number | null;
  stageTiming?: {
    stage1?: number | null;
    stage2?: number | null;
    stage3?: number | null;
    stage4?: number | null;
  } | null;
}

/** Prompt metadata carried by a legacy compatibility message. */
export interface LegacyMessagePromptInfo {
  promptName?: string | null;
  promptToggles?: Array<{ key: string; value?: string | null }> | null;
  promptText?: OpenAIChat[] | null;
}

/** Legacy message shape used during compatibility migration. */
export interface LegacyMessageLike {
  illustrations?: Illustration[] | null;
  role?: "user" | "char" | null;
  data?: string | null;
  saying?: string | null;
  chatId?: string | null;
  time?: number | null;
  generationInfo?: LegacyMessageGenerationInfo | null;
  promptInfo?: LegacyMessagePromptInfo | null;
  name?: string | null;
  otherUser?: boolean | null;
  disabled?: boolean | "allBefore" | null;
  isComment?: boolean | null;
}

type LegacyBookmarkLike = {
  messageId: string;
  name?: string;
};

type LegacyBranchLike = {
  id: string;
  reason?: string;
  createdAt?: number;
  messages?: LegacyMessageLike[];
  scriptstate?: ScriptStateRecord | null;
  GLGlobalVariables?: Record<string, string> | null;
  useLocallySetGlobalVariables?: boolean | null;
};

type LegacyBranchStateLike = {
  activeBranchId?: string;
  baseMessageIndex: number;
  branches?: LegacyBranchLike[];
};

export interface LegacyChatLike {
  id?: string;
  name?: string;
  message?: LegacyMessageLike[];
  localLore?: object[];
  hypaV2Data?: SerializableHypaV2Data;
  hypaV3Data?: SerializableHypaV3Data;
  scriptstate?: ScriptStateRecord;
  GLGlobalVariables?: Record<string, string>;
  useLocallySetGlobalVariables?: boolean;
  bookmarks?: Array<string | LegacyBookmarkLike>;
  bookmarkNames?: Record<string, string>;
  branch?: ChatBranchInfo;
  branchState?: LegacyBranchStateLike;
  isStreaming?: boolean;
  activeStreamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode;
  preventMessageCompaction?: boolean;
  messagesLoaded?: boolean;
  messagesFullyLoaded?: boolean;
  messageOffset?: number;
  messageTotal?: number;
  detailsLoaded?: boolean;
}

export interface LegacyCharacterLike {
  chaId?: string;
  type?: string;
  chats?: LegacyChatLike[];
  chatPage?: number;
  coldstorage?: string;
  coldStoragedChats?: string[];
  additionalAssetFolders?: Array<{
    id: string;
    name: string;
    parentId?: string;
  }>;
  additionalAssetFolderAssignments?: Record<string, string>;
}

/** Stored cold-storage payload shapes supported during compatibility materialization. */
export interface StoredColdRecord {
  message?: LegacyMessageLike[];
  character?: LegacyCharacterLike;
  hypaV2Data?: SerializableHypaV2Data | null;
  hypaV3Data?: SerializableHypaV3Data | null;
  scriptstate?: ScriptStateRecord | null;
  localLore?: object[];
}

export type ColdStorageValue = string | LegacyMessageLike[] | StoredColdRecord;
export type ColdStorageValueMap = ReadonlyMap<string, ColdStorageValue>;

export interface CompatibilityOptions {
  cloneValue?: CloneValue;
  coldStorageHeader?: string;
  idFactory?: IdFactory;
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
): ColdStorageValue | undefined {
  if (!key || !values) return undefined;
  return values.get(key);
}

function applyStoredColdRecord(
  chat: LegacyChatLike,
  stored: StoredColdRecord,
  cloneValue: CloneValue,
): void {
  if (!stored.message) return;
  chat.message = cloneValue(stored.message);
  chat.hypaV2Data =
    stored.hypaV2Data == null ? undefined : cloneValue(stored.hypaV2Data);
  chat.hypaV3Data =
    stored.hypaV3Data == null ? undefined : cloneValue(stored.hypaV3Data);
  chat.scriptstate =
    stored.scriptstate == null ? undefined : cloneValue(stored.scriptstate);
  chat.localLore = cloneValue(
    (Array.isArray(stored.localLore) ? stored.localLore : chat.localLore) ?? [],
  );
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
  if (stored === undefined || typeof stored === "string") return chat;
  if (Array.isArray(stored)) {
    chat.message = cloneValue(stored);
    return chat;
  }
  applyStoredColdRecord(chat, stored, cloneValue);
  return chat;
}

interface ColdCharacterRestore {
  base: LegacyCharacterLike;
  wholeCharacterRestored: boolean;
}

function resolveColdCharacterRestore(
  source: LegacyCharacterLike,
  values: ColdStorageValueMap | undefined,
): ColdCharacterRestore {
  let base: LegacyCharacterLike = source;
  let wholeCharacterRestored = !source.coldstorage;
  const stored = coldStorageValue(values, source.coldstorage);
  const character =
    stored !== undefined && typeof stored !== "string" && !Array.isArray(stored)
      ? stored.character
      : undefined;
  if (character && (!source.chaId || character.chaId === source.chaId)) {
    base = character;
    wholeCharacterRestored = true;
  }
  return { base, wholeCharacterRestored };
}

function materializeColdCharacterForCompatibility(
  source: LegacyCharacterLike,
  values?: ColdStorageValueMap,
  options: CompatibilityOptions = {},
): LegacyCharacterLike {
  const { cloneValue, coldStorageHeader } = resolveOptions(options);
  const { base, wholeCharacterRestored } = resolveColdCharacterRestore(
    source,
    values,
  );

  const character = cloneValue(base);
  character.chats = (base.chats || []).map((chat) =>
    materializeColdChat(chat, values, options),
  );
  const unresolved = character.chats.some((chat) => {
    const firstData = chat.message?.[0]?.data;
    return (
      typeof firstData === "string" && firstData.startsWith(coldStorageHeader)
    );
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

function resolveBookmarkTarget(
  bookmark: string | LegacyBookmarkLike,
  names: Record<string, string>,
  idMap: Map<string, string>,
): LegacyBookmarkLike | null {
  const oldId = typeof bookmark === "string" ? bookmark : bookmark.messageId;
  if (!oldId) return null;
  const messageId = idMap.get(oldId);
  if (!messageId) return null;

  const name = typeof bookmark === "string" ? names[oldId] : bookmark.name;
  return name ? { messageId, name } : { messageId };
}

function remapBookmarks(chat: LegacyChatLike, idMap: Map<string, string>) {
  if (!Array.isArray(chat.bookmarks)) return;
  const names =
    chat.bookmarkNames && typeof chat.bookmarkNames === "object"
      ? chat.bookmarkNames
      : {};

  const next: LegacyBookmarkLike[] = [];
  for (const bookmark of chat.bookmarks) {
    const target = resolveBookmarkTarget(bookmark, names, idMap);
    if (target) next.push(target);
  }

  chat.bookmarks = next;
  delete chat.bookmarkNames;
}

function applyScriptStateField(
  chat: LegacyChatLike,
  branch: LegacyBranchLike,
  cloneValue: CloneValue,
): void {
  if (!Object.prototype.hasOwnProperty.call(branch, "scriptstate")) return;
  if (branch.scriptstate == null) delete chat.scriptstate;
  else chat.scriptstate = cloneValue(branch.scriptstate);
}

function applyGlobalVariablesField(
  chat: LegacyChatLike,
  branch: LegacyBranchLike,
  cloneValue: CloneValue,
): void {
  if (!Object.prototype.hasOwnProperty.call(branch, "GLGlobalVariables")) {
    return;
  }
  if (branch.GLGlobalVariables == null) delete chat.GLGlobalVariables;
  else chat.GLGlobalVariables = cloneValue(branch.GLGlobalVariables);
}

function applyLocalVariablesField(
  chat: LegacyChatLike,
  branch: LegacyBranchLike,
): void {
  if (
    !Object.prototype.hasOwnProperty.call(
      branch,
      "useLocallySetGlobalVariables",
    )
  ) {
    return;
  }
  if (branch.useLocallySetGlobalVariables == null) {
    delete chat.useLocallySetGlobalVariables;
  } else {
    chat.useLocallySetGlobalVariables = branch.useLocallySetGlobalVariables;
  }
}

function applyBranchScriptState(
  chat: LegacyChatLike,
  branch: LegacyBranchLike | undefined,
  cloneValue: CloneValue,
) {
  if (!branch || typeof branch !== "object") return;
  if (chat.branchState?.activeBranchId === branch.id) return;
  applyScriptStateField(chat, branch, cloneValue);
  applyGlobalVariablesField(chat, branch, cloneValue);
  applyLocalVariablesField(chat, branch);
}

interface StandaloneChatInput {
  source: LegacyChatLike;
  messages: LegacyMessageLike[];
  name: string;
  idFactory: IdFactory;
  cloneValue: CloneValue;
  branch: LegacyBranchLike | undefined;
}

function makeStandaloneChat(input: StandaloneChatInput): LegacyChatLike {
  const { source, messages, name, idFactory, cloneValue, branch } = input;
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

function branchNameSuffix(
  branch: LegacyBranchLike,
  branchIndex: number,
  rerollIndex: number,
): { suffix: string; branchIndex: number; rerollIndex: number } {
  if (branch.reason === "root") {
    return { suffix: "", branchIndex, rerollIndex };
  }
  if (branch.reason === "reroll") {
    return {
      suffix: ` (Reroll ${rerollIndex + 1})`,
      branchIndex,
      rerollIndex: rerollIndex + 1,
    };
  }
  return {
    suffix: ` (Branch ${branchIndex + 1})`,
    branchIndex: branchIndex + 1,
    rerollIndex,
  };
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
    const named = branchNameSuffix(branch, branchIndex, rerollIndex);
    branchIndex = named.branchIndex;
    rerollIndex = named.rerollIndex;
    return makeStandaloneChat({
      source,
      messages: getBranchMessages(source, branch, cloneValue),
      name: `${source.name || "Chat"}${named.suffix}`,
      idFactory,
      cloneValue,
      branch,
    });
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

interface LegacyDatabaseView {
  characters?: LegacyCharacterLike[];
  moduleFolders?: ModuleFolder[];
}

function makeLegacyCompatibleDatabase<T extends object>(
  database: T,
  coldStorageValues: ColdStorageValueMap = new Map(),
  options: CompatibilityOptions = {},
): T {
  if (typeof database !== "object" || Array.isArray(database)) return database;
  const portable = { ...database };
  const view: LegacyDatabaseView = portable;
  if (Array.isArray(view.characters)) {
    view.characters = expandCharactersForCompatibility(
      view.characters,
      options.idFactory || randomUUID,
      coldStorageValues,
      options,
    ).map((character) => {
      delete character.additionalAssetFolders;
      delete character.additionalAssetFolderAssignments;
      return character;
    });
  }

  delete view.moduleFolders;
  return portable;
}

export {
  COLD_STORAGE_HEADER,
  materializeColdCharacterForCompatibility,
  expandChatBranchesForCompatibility,
  expandCharacterBranchesForCompatibility,
  expandCharactersForCompatibility,
  makeLegacyCompatibleDatabase,
};
