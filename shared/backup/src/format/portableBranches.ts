import type { ChatBranchInfo } from "../../../protocol/domain/databaseRecords.ts";
import type { StreamingDisplayOptimizationMode } from "../../../protocol/domain/legacy/chat.ts";
import type { LegacyBranchStateLike } from "./compatibility.ts";

export interface PortableBranchGraph {
  branches: Array<{
    id: string;
    chatId?: string;
    parentBranchId?: string | null;
    forkMessageId?: string | null;
    headMessageId?: string | null;
    reason: "root" | "manual" | "reroll";
    createdAt: number;
  }>;
  activeBranchId?: string | null;
  messages: Array<{ chatId?: string }>;
  links: Array<{
    messageId: string;
    parentMessageId?: string | null;
    originBranchId: string;
    position?: number;
  }>;
}

export type PortableBranchGraphMap = Record<string, PortableBranchGraph>;

interface PortableMessageLike {
  chatId?: string;
}

interface PortableBookmarkLike {
  messageId: string;
  name?: string;
}

interface PortableChatLike {
  id?: string;
  name?: string;
  message?: PortableMessageLike[];
  bookmarks?: Array<string | PortableBookmarkLike>;
  bookmarkNames?: Record<string, string>;
  branch?: ChatBranchInfo;
  branchState?: LegacyBranchStateLike;
  activeBranchId?: string;
  isStreaming?: boolean;
  activeStreamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode;
  preventMessageCompaction?: boolean;
  messagesLoaded?: boolean;
  messagesFullyLoaded?: boolean;
  messageOffset?: number;
  messageTotal?: number;
  detailsLoaded?: boolean;
}

interface PortableCharacterLike {
  chats?: PortableChatLike[];
  chatPage?: number;
}

interface PortableDatabaseLike {
  characters?: PortableCharacterLike[];
  haejeokBranchGraphs?: PortableBranchGraphMap;
}

const NATIVE_BRANCH_GRAPHS_KEY = "haejeokBranchGraphs";

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

function randomUUID(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  throw new Error("A portable branch idFactory is required");
}

function stripLegacyBranchFields<T extends PortableChatLike>(chat: T): T {
  delete chat.branch;
  delete chat.branchState;
  delete chat.activeBranchId;
  return chat;
}

function branchRoot(
  graph: PortableBranchGraph | undefined,
): PortableBranchGraph["branches"][number] | undefined {
  const branches = Array.isArray(graph?.branches) ? graph.branches : [];
  const ids = new Set(branches.map((branch) => branch.id).filter(Boolean));
  return (
    branches.find((branch) => branch.reason === "root") ||
    branches.find(
      (branch) =>
        branch.id &&
        (!branch.parentBranchId || !ids.has(branch.parentBranchId)),
    ) ||
    branches[0]
  );
}

function messageIndexById(
  graph: PortableBranchGraph,
): Map<string, PortableMessageLike> {
  const messageById = new Map<string, PortableMessageLike>();
  for (const message of graph.messages) {
    if (message.chatId) messageById.set(message.chatId, message);
  }
  return messageById;
}

function portableBranchPath(
  graph: PortableBranchGraph | undefined,
  branchId: string,
): PortableMessageLike[] {
  const branch = (graph?.branches || []).find((item) => item.id === branchId);
  if (!branch || !graph) return [];
  const messageById = messageIndexById(graph);
  const parentById = new Map<string, string | undefined>(
    graph.links.map((link) => [
      link.messageId,
      link.parentMessageId ?? undefined,
    ]),
  );
  const reversed: PortableMessageLike[] = [];
  const seen = new Set<string>();
  let current = branch.headMessageId || branch.forkMessageId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const message = messageById.get(current);
    if (!message) break;
    reversed.push(message);
    current = parentById.get(current);
  }
  return reversed.reverse().map(cloneValue);
}

function preparePortableChatForBranchRestore(
  sourceChat: PortableChatLike | undefined,
  graph: PortableBranchGraph | undefined,
): PortableChatLike {
  const chat = stripLegacyBranchFields(cloneValue(sourceChat || {}));
  const root = branchRoot(graph);
  if (!root) return chat;
  const rootPath = portableBranchPath(graph, root.id);
  chat.message = rootPath;
  chat.messageOffset = 0;
  chat.messageTotal = rootPath.length;
  chat.messagesLoaded = true;
  chat.messagesFullyLoaded = true;
  chat.detailsLoaded = true;
  return chat;
}

async function loadPortableBranchGraphForExport(
  chatId: string,
  loadGraph: (chatId: string) => Promise<PortableBranchGraph | null | undefined>,
  loadBranchMessages: (
    chatId: string,
    branchId: string,
  ) => Promise<Array<{ chatId?: string }> | null | undefined>,
): Promise<PortableBranchGraph> {
  const graph = await loadGraph(chatId);
  if (!graph) {
    throw new Error(`Branch export could not load graph for ${chatId}`);
  }

  if (!Array.isArray(graph.branches) || graph.branches.length === 0) {
    return graph;
  }

  const fullMessagesById = new Map<string, { chatId?: string }>();
  for (const branch of graph.branches) {
    const messages = await loadBranchMessages(chatId, branch.id);
    for (const message of messages || []) {
      if (message.chatId && !fullMessagesById.has(message.chatId)) {
        fullMessagesById.set(message.chatId, message);
      }
    }
  }

  const missingMessageIds: string[] = [];
  const messages = graph.messages.map((message) => {
    if (!message.chatId) {
      throw new Error(
        `Branch export encountered a message without an id in ${chatId}`,
      );
    }

    const fullMessage = fullMessagesById.get(message.chatId);
    if (!fullMessage) missingMessageIds.push(message.chatId);
    return fullMessage || message;
  });
  if (missingMessageIds.length > 0) {
    throw new Error(
      `Branch export could not load full message data for ${missingMessageIds.join(", ")}`,
    );
  }

  return { ...graph, messages };
}

async function attachPortableDatabaseBranchGraphs<T extends PortableDatabaseLike>(
  database: T,
  loadGraph: (chatId: string) => Promise<PortableBranchGraph | null | undefined>,
): Promise<T> {
  const result = cloneValue(database);
  const graphs: PortableBranchGraphMap = {};
  for (const character of result.characters || []) {
    for (const chat of character.chats || []) {
      stripLegacyBranchFields(chat);
      if (!chat.id) continue;
      const graph = await loadGraph(chat.id);
      if (Array.isArray(graph?.branches) && graph.branches.length > 1) {
        graphs[chat.id] = cloneValue(graph);
      }
    }
  }

  const record = result;
  if (Object.keys(graphs).length > 0) record[NATIVE_BRANCH_GRAPHS_KEY] = graphs;
  else delete record[NATIVE_BRANCH_GRAPHS_KEY];
  return result;
}

function extractPortableDatabaseBranchGraphs<T extends PortableDatabaseLike>(
  source: T,
): { database: T; branchGraphs: PortableBranchGraphMap } {
  const database = cloneValue(source);
  const raw = database[NATIVE_BRANCH_GRAPHS_KEY];
  const branchGraphs: PortableBranchGraphMap = raw ? cloneValue(raw) : {};
  delete database[NATIVE_BRANCH_GRAPHS_KEY];
  return { database, branchGraphs };
}

function restoreChatGraphs(
  chats: PortableChatLike[],
  branchGraphs: PortableBranchGraphMap,
): void {
  for (let index = 0; index < chats.length; index++) {
    const chat = chats[index];
    if (!chat.id) continue;
    const graph = Object.hasOwn(branchGraphs, chat.id)
      ? branchGraphs[chat.id]
      : undefined;
    if (graph) {
      chats[index] = preparePortableChatForBranchRestore(chat, graph);
    }
  }
}

function preparePortableDatabaseForBranchRestore<T extends PortableDatabaseLike>(
  source: T,
): { database: T; branchGraphs: PortableBranchGraphMap } {
  // Restore owns the freshly decoded database object, so transfer the branch
  // graph out of it instead of deep-cloning the entire database and graph.
  // This avoids retaining several complete copies of large chat histories.
  const database = source;
  const raw = database[NATIVE_BRANCH_GRAPHS_KEY];
  const branchGraphs: PortableBranchGraphMap = raw ?? {};
  delete database[NATIVE_BRANCH_GRAPHS_KEY];
  for (const character of database.characters || []) {
    const chats = character.chats;
    if (!chats) continue;
    restoreChatGraphs(chats, branchGraphs);
  }

  return { database, branchGraphs };
}

function cloneMessagesWithFreshIds(
  messages: PortableMessageLike[] | undefined,
  idFactory: () => string,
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

function resolveBookmarkTarget(
  bookmark: string | PortableBookmarkLike,
  names: Record<string, string>,
  idMap: Map<string, string>,
): PortableBookmarkLike | null {
  const oldId = typeof bookmark === "string" ? bookmark : bookmark.messageId;
  if (!oldId) return null;
  const messageId = idMap.get(oldId);
  if (!messageId) return null;

  const name = typeof bookmark === "string" ? names[oldId] : bookmark.name;
  return name ? { messageId, name } : { messageId };
}

function remapBookmarks(chat: PortableChatLike, idMap: Map<string, string>) {
  if (!Array.isArray(chat.bookmarks)) return;
  const names = chat.bookmarkNames ?? {};

  const next: PortableBookmarkLike[] = [];
  for (const bookmark of chat.bookmarks) {
    const target = resolveBookmarkTarget(bookmark, names, idMap);
    if (target) next.push(target);
  }

  chat.bookmarks = next;
  delete chat.bookmarkNames;
}

function standaloneChatFromGraph(
  source: PortableChatLike,
  messages: PortableMessageLike[],
  name: string,
  idFactory: () => string,
): PortableChatLike {
  const chat = stripLegacyBranchFields(cloneValue(source));
  const cloned = cloneMessagesWithFreshIds(messages, idFactory);
  chat.id = idFactory();
  chat.name = name;
  chat.message = cloned.messages;
  remapBookmarks(chat, cloned.idMap);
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

function expandChatBranchGraphForCompatibility(
  source: PortableChatLike,
  graph: PortableBranchGraph | undefined,
  idFactory: () => string = randomUUID,
) {
  const branches = Array.isArray(graph?.branches) ? [...graph.branches] : [];
  if (branches.length <= 1 || !graph) {
    return {
      chats: [stripLegacyBranchFields(cloneValue(source))],
      activeIndex: 0,
    };
  }

  const root = branchRoot(graph);
  const ordered = branches.sort((left, right) => {
    if (left.id === root?.id) return -1;
    if (right.id === root?.id) return 1;
    return Number(left.createdAt || 0) - Number(right.createdAt || 0);
  });
  let branchIndex = 0;
  let rerollIndex = 0;
  const chats = ordered.map((branch) => {
    const named = branchSuffix(
      branch,
      root?.id,
      branchIndex,
      rerollIndex,
    );
    branchIndex = named.branchIndex;
    rerollIndex = named.rerollIndex;
    return standaloneChatFromGraph(
      source,
      portableBranchPath(graph, branch.id),
      `${source.name || "Chat"}${named.suffix}`,
      idFactory,
    );
  });
  return {
    chats,
    activeIndex: Math.max(
      0,
      ordered.findIndex((branch) => branch.id === graph.activeBranchId),
    ),
  };
}

interface BranchSuffixResult {
  suffix: string;
  branchIndex: number;
  rerollIndex: number;
}

function branchSuffix(
  branch: PortableBranchGraph["branches"][number],
  rootId: string | undefined,
  branchIndex: number,
  rerollIndex: number,
): BranchSuffixResult {
  if (branch.id === rootId) {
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

function expandCharacterChatsForCompatibility(
  character: PortableCharacterLike,
  branchGraphs: PortableBranchGraphMap,
  idFactory: () => string,
): void {
  const sourceChats = Array.isArray(character.chats) ? character.chats : [];
  const nextChats: PortableChatLike[] = [];
  let nextChatPage = 0;
  for (let index = 0; index < sourceChats.length; index++) {
    const chat = sourceChats[index];
    const graph = chat.id ? branchGraphs[chat.id] : undefined;
    const expanded = graph
      ? expandChatBranchGraphForCompatibility(chat, graph, idFactory)
      : {
          chats: [stripLegacyBranchFields(cloneValue(chat))],
          activeIndex: 0,
        };
    if (index === Number(character.chatPage || 0)) {
      nextChatPage = nextChats.length + expanded.activeIndex;
    }

    nextChats.push(...expanded.chats);
  }

  character.chats = nextChats;
  character.chatPage = Math.min(
    Math.max(0, nextChatPage),
    Math.max(0, nextChats.length - 1),
  );
}

function expandPortableDatabaseBranchGraphsForCompatibility<
  T extends PortableDatabaseLike,
>(source: T, idFactory: () => string = randomUUID): T {
  const { database, branchGraphs } =
    extractPortableDatabaseBranchGraphs(source);
  for (const character of database.characters || []) {
    expandCharacterChatsForCompatibility(character, branchGraphs, idFactory);
  }

  return database;
}

export {
  NATIVE_BRANCH_GRAPHS_KEY,
  stripLegacyBranchFields,
  portableBranchPath,
  preparePortableChatForBranchRestore,
  loadPortableBranchGraphForExport,
  attachPortableDatabaseBranchGraphs,
  extractPortableDatabaseBranchGraphs,
  preparePortableDatabaseForBranchRestore,
  expandChatBranchGraphForCompatibility,
  expandPortableDatabaseBranchGraphsForCompatibility,
};
