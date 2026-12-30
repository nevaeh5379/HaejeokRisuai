import { z } from "zod";
import { illustrationSchema } from "../../../protocol/src/illustration.ts";
import { COLD_STORAGE_HEADER } from "./coldStorage.ts";

/** Returns `value` when it is a plain non-array object, otherwise `null`. 배열이 아닌 일반 객체이면 반환하고 아니면 `null`을 반환한다. */
function parsePlainObject(value: unknown): object | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

export type CloneValue = <T>(value: T) => T;
export type IdFactory = () => string;
export type ColdStorageValueMap = ReadonlyMap<string, unknown>;

export interface CompatibilityOptions {
  cloneValue?: CloneValue;
  coldStorageHeader?: string;
  idFactory?: IdFactory;
}

/** Legacy generation metadata carried by a compatibility message. */
const legacyMessageGenerationInfoSchema = z.strictObject({
  model: z.string().nullish(),
  generationId: z.string().nullish(),
  inputTokens: z.number().nullish(),
  outputTokens: z.number().nullish(),
  maxContext: z.number().nullish(),
  stageTiming: z
    .strictObject({
      stage1: z.number().nullish(),
      stage2: z.number().nullish(),
      stage3: z.number().nullish(),
      stage4: z.number().nullish(),
    })
    .nullish(),
});

/** One prompt toggle entry carried by a compatibility message. */
const legacyMessagePromptToggleSchema = z.strictObject({
  key: z.string(),
  value: z.string().nullish(),
});

/** One legacy OpenAI chat entry carried by compatibility prompt text. */
const legacyOpenAIChatSchema = z.strictObject({
  role: z.enum(["system", "user", "assistant", "function"]),
  content: z.string(),
  memo: z.string().nullish(),
  name: z.string().nullish(),
  removable: z.boolean().nullish(),
  attr: z.array(z.string()).nullish(),
  multimodals: z
    .array(
      z.strictObject({
        type: z.enum(["image", "video", "audio", "signature"]),
        base64: z.string(),
        height: z.number().nullish(),
        width: z.number().nullish(),
      }),
    )
    .nullish(),
  thoughts: z.array(z.string()).nullish(),
  cachePoint: z.boolean().nullish(),
});

/** Prompt metadata of a legacy compatibility message. */
const legacyMessagePromptInfoSchema = z.strictObject({
  promptName: z.string().nullish(),
  promptToggles: z.array(legacyMessagePromptToggleSchema).nullish(),
  promptText: z.array(legacyOpenAIChatSchema).nullish(),
});

/** Validates the legacy message fields used during compatibility migration. */
const legacyMessageSchema = z.strictObject({
  illustrations: z.array(illustrationSchema).nullish(),
  role: z.enum(["user", "char"]).nullish(),
  data: z.string().nullish(),
  saying: z.string().nullish(),
  chatId: z.string().nullish(),
  time: z.number().nullish(),
  generationInfo: legacyMessageGenerationInfoSchema.nullish(),
  promptInfo: legacyMessagePromptInfoSchema.nullish(),
  name: z.string().nullish(),
  otherUser: z.boolean().nullish(),
  disabled: z.union([z.boolean(), z.literal("allBefore")]).nullish(),
  isComment: z.boolean().nullish(),
});

type LegacyMessageLike = z.infer<typeof legacyMessageSchema>;

type LegacyBookmarkLike = {
  messageId: string;
  name?: string;
};

type LegacyBranchLike = {
  id: string;
  reason?: string;
  createdAt?: number;
  messages?: LegacyMessageLike[];
  scriptstate?: unknown;
  GLGlobalVariables?: unknown;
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
  localLore?: object[];
  hypaV2Data?: unknown;
  hypaV3Data?: unknown;
  scriptstate?: unknown;
  GLGlobalVariables?: unknown;
  useLocallySetGlobalVariables?: boolean;
  bookmarks?: Array<string | LegacyBookmarkLike>;
  bookmarkNames?: Record<string, string>;
  branch?: unknown;
  branchState?: LegacyBranchStateLike;
  isStreaming?: boolean;
  activeStreamingDisplayOptimizationMode?: unknown;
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
  coldStoragedChats?: unknown;
  additionalAssetFolders?: unknown;
  additionalAssetFolderAssignments?: unknown;
};

function parseMessageList(value: unknown): LegacyMessageLike[] | null {
  if (!Array.isArray(value)) return null;
  const messages: LegacyMessageLike[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    const parsed = legacyMessageSchema.safeParse(item);
    if (!parsed.success) return null;
    messages.push(parsed.data);
  }
  return messages;
}

function parseJsonField(value: unknown): unknown {
  return value === null ? undefined : value;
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

interface StoredColdRecordFields {
  message?: LegacyMessageLike[];
  hypaV2Data?: unknown;
  hypaV3Data?: unknown;
  scriptstate?: unknown;
  localLore?: unknown;
}

function parseStoredColdRecord(value: unknown): StoredColdRecordFields | null {
  const record = parsePlainObject(value);
  if (!record) return null;
  const message = "message" in record ? parseMessageList(record.message) : null;
  return {
    message: message ?? undefined,
    hypaV2Data: parseJsonField("hypaV2Data" in record ? record.hypaV2Data : undefined),
    hypaV3Data: parseJsonField("hypaV3Data" in record ? record.hypaV3Data : undefined),
    scriptstate: parseJsonField(
      "scriptstate" in record ? record.scriptstate : undefined,
    ),
    localLore: "localLore" in record ? record.localLore : undefined,
  };
}

function parseStoredColdCharacter(value: unknown): LegacyCharacterLike | null {
  const record = parsePlainObject(value);
  if (!record) return null;
  const character = "character" in record ? record.character : undefined;
  if (!character || typeof character !== "object" || Array.isArray(character)) {
    return null;
  }
  return character;
}

function applyStoredColdRecord(
  chat: LegacyChatLike,
  stored: unknown,
  cloneValue: CloneValue,
): void {
  const record = parseStoredColdRecord(stored);
  if (!record || !record.message) return;
  chat.message = cloneValue(record.message);
  chat.hypaV2Data = cloneValue(record.hypaV2Data);
  chat.hypaV3Data = cloneValue(record.hypaV3Data);
  chat.scriptstate = cloneValue(record.scriptstate);
  chat.localLore = cloneValue(
    (Array.isArray(record.localLore) ? record.localLore : chat.localLore) ??
      [],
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
  const messages = parseMessageList(stored);
  if (messages) {
    chat.message = cloneValue(messages);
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
  const character = parseStoredColdCharacter(stored);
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
  const {
    source,
    messages,
    name,
    idFactory,
    cloneValue,
    branch,
  } = input;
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
    return { suffix: ` (Reroll ${rerollIndex + 1})`, branchIndex, rerollIndex: rerollIndex + 1 };
  }
  return { suffix: ` (Branch ${branchIndex + 1})`, branchIndex: branchIndex + 1, rerollIndex };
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
  moduleFolders?: unknown;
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

export type { LegacyCharacterLike, LegacyChatLike, LegacyMessageLike };

export {
  COLD_STORAGE_HEADER,
  materializeColdCharacterForCompatibility,
  expandChatBranchesForCompatibility,
  expandCharacterBranchesForCompatibility,
  expandCharactersForCompatibility,
  makeLegacyCompatibleDatabase,
};
