import type { Message } from "./domain/database.ts";
import type { ChatFields } from "./domain/chat.ts";
import type { JsonValue } from "./json.ts";
import { parseJsonObject, parseJsonValue } from "./jsonValue.ts";

/** Runtime-only chat state carried over from a legacy branch. */
export type LegacyBranchRuntimeState = Pick<
  ChatFields,
  "scriptstate" | "GLGlobalVariables" | "useLocallySetGlobalVariables"
>;

export interface LegacyBranchMigrationMessage {
  id: string;
  position: number;
  /** Legacy message document, re-keyed with the migrated message id. */
  data: Message;
}

export interface LegacyBranchMigrationLink {
  messageId: string;
  parentMessageId?: string;
  originBranchId: string;
}

export interface LegacyBranchMigrationBranch {
  id: string;
  parentBranchId?: string;
  forkMessageId?: string;
  headMessageId?: string;
  reason: "root" | "manual" | "reroll";
  createdAt: number;
  runtimeState: LegacyBranchRuntimeState;
}

export interface LegacyBranchMigrationPlan {
  chatId: string;
  activeBranchId: string;
  branches: LegacyBranchMigrationBranch[];
  messages: LegacyBranchMigrationMessage[];
  links: LegacyBranchMigrationLink[];
}

export interface LegacyBranchMessageInput {
  chatId?: JsonValue;
  [key: string]: JsonValue | undefined;
}

export interface LegacyBranchInput {
  id: string;
  parentBranchId?: string;
  reason: string;
  createdAt?: number | string;
  messages?: LegacyBranchMessageInput[];
  scriptstate?: JsonValue;
  GLGlobalVariables?: JsonValue;
  useLocallySetGlobalVariables?: boolean;
}

export interface LegacyBranchChatInput {
  id?: string;
  message?: object[];
  branchState?: object | null;
}

type BranchState = {
  branches?: JsonValue[];
  activeBranchId?: unknown;
};

function property(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

function messageSignature(message: LegacyBranchMessageInput | undefined): string {
  const body = message ?? {};
  const entries = Object.entries(body).filter(([key]) => key !== "chatId");
  return JSON.stringify(Object.fromEntries(entries), (key, value: unknown) =>
    value === undefined ? "__RISU_UNDEFINED__" : value,
  );
}

function messageInput(value: unknown): LegacyBranchMessageInput {
  return parseJsonObject(value) ?? {};
}

function messageList(value: unknown): LegacyBranchMessageInput[] {
  if (!Array.isArray(value)) return [];
  const result: LegacyBranchMessageInput[] = [];
  for (const item of value) result.push(messageInput(item));
  return result;
}

function parseBranchState(value: object | null | undefined): BranchState | null {
  if (!value) return null;
  const branches = property(value, "branches");
  const activeBranchId = property(value, "activeBranchId");
  return {
    branches: Array.isArray(branches) ? branches : undefined,
    activeBranchId,
  };
}

function materializeLegacyTimeline(
  chat: LegacyBranchChatInput,
  branch: LegacyBranchInput,
): LegacyBranchMessageInput[];
function materializeLegacyTimeline(
  chat: LegacyBranchChatInput,
  branch: LegacyBranchInput,
): LegacyBranchMessageInput[] {
  const state = parseBranchState(chat.branchState);
  const messages = messageList(chat.message);
  if (!state || state.activeBranchId === branch.id) {
    return cloneValue(messages);
  }
  const rawBase = property(state, "baseMessageIndex");
  const base = typeof rawBase === "number" ? rawBase : -1;
  const prefix = messages.slice(0, Math.max(0, base + 1));
  return [
    ...cloneValue(prefix),
    ...cloneValue(messageList(branch.messages)),
  ];
}

function orderLegacyBranches(
  branches: LegacyBranchInput[],
): LegacyBranchInput[] {
  const byId = new Map(branches.map((branch) => [branch.id, branch]));
  const ordered: LegacyBranchInput[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const sorted = [...branches].sort((left, right) => {
    if (left.reason === "root" && right.reason !== "root") return -1;
    if (right.reason === "root" && left.reason !== "root") return 1;
    return Number(left.createdAt || 0) - Number(right.createdAt || 0);
  });
  const visit = (branch: LegacyBranchInput): void => {
    if (visited.has(branch.id)) return;
    if (visiting.has(branch.id)) return;
    visiting.add(branch.id);
    if (branch.parentBranchId && byId.has(branch.parentBranchId)) {
      const parent = byId.get(branch.parentBranchId);
      if (parent) visit(parent);
    }
    visiting.delete(branch.id);
    visited.add(branch.id);
    ordered.push(branch);
  };
  sorted.forEach(visit);
  return ordered;
}

function optionalJson(value: unknown): JsonValue | undefined {
  const parsed = parseJsonValue(value);
  return parsed === null ? undefined : parsed;
}

function branchMetadata(value: object) {
  const parent = property(value, "parentBranchId");
  const reason = property(value, "reason");
  const createdAt = property(value, "createdAt");
  const useLocally = property(value, "useLocallySetGlobalVariables");
  return {
    parentBranchId: typeof parent === "string" ? parent : undefined,
    reason: typeof reason === "string" ? reason : "",
    createdAt:
      typeof createdAt === "number" || typeof createdAt === "string"
        ? createdAt
        : undefined,
    useLocallySetGlobalVariables:
      typeof useLocally === "boolean" ? useLocally : undefined,
  };
}

function collectBranch(value: unknown): LegacyBranchInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const id = property(value, "id");
  if (typeof id !== "string" || !id) return null;
  return {
    id,
    ...branchMetadata(value),
    messages: messageList(property(value, "messages")),
    scriptstate: optionalJson(property(value, "scriptstate")),
    GLGlobalVariables: optionalJson(property(value, "GLGlobalVariables")),
  };
}

function collectBranches(state: BranchState | null): LegacyBranchInput[] {
  const branches = state?.branches ?? [];
  const result: LegacyBranchInput[] = [];
  for (const branch of branches) {
    const parsed = collectBranch(branch);
    if (parsed) result.push(parsed);
  }
  return result;
}

/**
 * Extracts a non-empty message identifier from a legacy branch message payload.
 * 레거시 분기 메시지 페이로드에서 비어 있지 않은 메시지 식별자를 추출함.
 */
function readLegacyMessageId(value: LegacyBranchMessageInput): string | null {
  if (typeof value.id === "string" && value.id.length > 0) return value.id;
  if (typeof value.chatId === "string" && value.chatId.length > 0) {
    return value.chatId;
  }
  return null;
}

/**
 * Normalizes a legacy message `disabled` field into the required domain union.
 * 레거시 메시지의 `disabled` 필드를 필수 도메인 유니언으로 정규화함.
 */
function normalizeDisabledField(value: unknown): Message["disabled"] {
  if (value === true || value === "allBefore") return value;
  return false;
}

function parseMessage(value: LegacyBranchMessageInput): Message | null {
  const role = value.role;
  const data = value.data;
  const id = readLegacyMessageId(value);
  if (
    (role !== "user" && role !== "char") ||
    typeof data !== "string" ||
    !id
  ) {
    return null;
  }
  const result: Message = {
    id,
    role,
    data,
    disabled: normalizeDisabledField(value.disabled),
    otherUser: value.otherUser === true,
    isComment: value.isComment === true,
  };
  if (typeof value.saying === "string") result.saying = value.saying;
  if (typeof value.time === "number") result.time = value.time;
  if (typeof value.name === "string") result.name = value.name;
  return result;
}

function branchReason(
  branch: LegacyBranchInput,
  rootId: string,
): LegacyBranchMigrationBranch["reason"] {
  if (branch.id === rootId) return "root";
  return branch.reason === "reroll" ? "reroll" : "manual";
}

function parseScriptState(
  value: unknown,
): NonNullable<ChatFields["scriptstate"]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const result: NonNullable<ChatFields["scriptstate"]> = {};
  for (const [key, rawItem] of Object.entries(value)) {
    if (rawItem === null) {
      result[key] = null;
      continue;
    }
    const item = parseJsonValue(rawItem);
    if (
      item === null ||
      typeof item === "object"
    ) {
      return undefined;
    }
    result[key] = item;
  }
  return result;
}

function parseGlobalVariables(
  value: unknown,
): NonNullable<ChatFields["GLGlobalVariables"]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const result: NonNullable<ChatFields["GLGlobalVariables"]> = {};
  for (const [key, rawItem] of Object.entries(value)) {
    const item = parseJsonValue(rawItem);
    if (typeof item !== "string") return undefined;
    result[key] = item;
  }
  return result;
}

function runtimeState(branch: LegacyBranchInput): LegacyBranchRuntimeState {
  const result: LegacyBranchRuntimeState = {};
  const scriptstate = parseScriptState(branch.scriptstate);
  const globals = parseGlobalVariables(branch.GLGlobalVariables);
  if (scriptstate !== undefined) result.scriptstate = scriptstate;
  if (globals !== undefined) result.GLGlobalVariables = globals;
  if (branch.useLocallySetGlobalVariables !== undefined) {
    result.useLocallySetGlobalVariables =
      branch.useLocallySetGlobalVariables;
  }
  return result;
}

interface NodeStores {
  idFactory: () => string;
  nodeVariants: Map<string, string>;
  usedIds: Set<string>;
  messages: Map<string, LegacyBranchMigrationMessage>;
  links: Map<string, LegacyBranchMigrationLink>;
}

function variantKey(
  rawId: string | null,
  parentMessageId: string | undefined,
  signature: string,
): string {
  return `${rawId || "__NO_ID__"}\u0000${parentMessageId || "__ROOT__"}\u0000${signature}`;
}

function allocateId(rawId: string | null, stores: NodeStores): string {
  if (rawId && !stores.usedIds.has(rawId)) return rawId;
  let id = stores.idFactory();
  while (!id || stores.usedIds.has(id)) id = stores.idFactory();
  return id;
}

interface StoreNodeOptions {
  stores: NodeStores;
  key: string;
  resolvedId: string;
  branchId: string;
  message: LegacyBranchMessageInput | undefined;
  parentMessageId: string | undefined;
  position: number;
}

function storeNode(options: StoreNodeOptions): void {
  const {
    stores,
    key,
    resolvedId,
    branchId,
    message,
    parentMessageId,
    position,
  } = options;
  stores.usedIds.add(resolvedId);
  stores.nodeVariants.set(key, resolvedId);
  const stored: LegacyBranchMessageInput = {
    ...cloneValue(message ?? {}),
    chatId: resolvedId,
  };
  const parsedMessage = parseMessage(stored);
  if (!parsedMessage) throw new TypeError("legacy message is invalid");
  stores.messages.set(resolvedId, {
    id: resolvedId,
    position,
    data: parsedMessage,
  });
  stores.links.set(resolvedId, {
    messageId: resolvedId,
    parentMessageId: parentMessageId || undefined,
    originBranchId: branchId,
  });
}

interface ResolveNodeOptions {
  stores: NodeStores;
  branchId: string;
  message: LegacyBranchMessageInput | undefined;
  parentMessageId: string | undefined;
  position: number;
}

function resolveNode(options: ResolveNodeOptions): string {
  const {
    stores,
    branchId,
    message,
    parentMessageId,
    position,
  } = options;
  const rawId =
    typeof message?.chatId === "string" && message.chatId
      ? message.chatId
      : null;
  const signature = messageSignature(message);
  const key = variantKey(rawId, parentMessageId, signature);
  const existing = stores.nodeVariants.get(key);
  if (existing) return existing;
  const resolvedId = allocateId(rawId, stores);
  storeNode({
    stores,
    key,
    resolvedId,
    branchId,
    message,
    parentMessageId,
    position,
  });
  return resolvedId;
}

function populatePaths(
  chat: LegacyBranchChatInput,
  ordered: LegacyBranchInput[],
  stores: NodeStores,
  paths: Map<string, string[]>,
): void {
  for (const branch of ordered) {
    const timeline = materializeLegacyTimeline(chat, branch);
    const path: string[] = [];
    let parentMessageId: string | undefined;
    for (let position = 0; position < timeline.length; position++) {
      const resolvedId = resolveNode({
        stores,
        branchId: branch.id,
        message: timeline[position],
        parentMessageId,
        position,
      });
      path.push(resolvedId);
      parentMessageId = resolvedId;
    }
    paths.set(branch.id, path);
  }
}

function buildLegacyBranchMigrationPlan(
  chat: LegacyBranchChatInput,
  idFactory: () => string,
): LegacyBranchMigrationPlan | null;
function buildLegacyBranchMigrationPlan(
  chat: LegacyBranchChatInput,
  idFactory: () => string,
): LegacyBranchMigrationPlan | null {
  const state = parseBranchState(chat.branchState);
  const sourceBranches = collectBranches(state);
  if (!chat.id || sourceBranches.length <= 1) return null;
  if (typeof idFactory !== "function") {
    throw new TypeError("idFactory is required");
  }

  const ordered = orderLegacyBranches(sourceBranches);
  const branchIds = new Set(ordered.map((branch) => branch.id));
  const root =
    ordered.find((branch) => branch.reason === "root") ||
    ordered.find(
      (branch) =>
        !branch.parentBranchId || !branchIds.has(branch.parentBranchId),
    ) ||
    ordered[0];
  const paths = new Map<string, string[]>();
  const stores: NodeStores = {
    idFactory,
    nodeVariants: new Map(),
    usedIds: new Set(),
    messages: new Map(),
    links: new Map(),
  };
  populatePaths(chat, ordered, stores, paths);

  const rows = ordered.map((branch) =>
    branchRow(branch, root.id, branchIds, paths),
  );
  const rawActiveId = state?.activeBranchId;
  const activeBranchId =
    typeof rawActiveId === "string" && branchIds.has(rawActiveId)
      ? rawActiveId
      : root.id;
  return {
    chatId: chat.id,
    activeBranchId,
    branches: rows,
    messages: [...stores.messages.values()],
    links: [...stores.links.values()],
  };
}

function resolveParentBranchId(
  branch: LegacyBranchInput,
  rootId: string,
  branchIds: Set<string>,
): string | undefined {
  if (branch.id === rootId) return undefined;
  const parent = branch.parentBranchId;
  if (parent && branchIds.has(parent)) return parent;
  return rootId;
}

function commonPathLength(path: string[], parentPath: string[]): number {
  let common = 0;
  while (
    common < path.length &&
    common < parentPath.length &&
    path[common] === parentPath[common]
  ) {
    common++;
  }
  return common;
}

function branchRow(
  branch: LegacyBranchInput,
  rootId: string,
  branchIds: Set<string>,
  paths: Map<string, string[]>,
): LegacyBranchMigrationBranch {
  const parentBranchId = resolveParentBranchId(branch, rootId, branchIds);
  const path = paths.get(branch.id) ?? [];
  const parentPath = parentBranchId ? paths.get(parentBranchId) ?? [] : [];
  const common = commonPathLength(path, parentPath);
  return {
    id: branch.id,
    parentBranchId,
    forkMessageId: common > 0 ? path[common - 1] : undefined,
    headMessageId: path.at(-1),
    reason: branchReason(branch, rootId),
    createdAt: Number(branch.createdAt || 0),
    runtimeState: runtimeState(branch),
  };
}

export { buildLegacyBranchMigrationPlan, materializeLegacyTimeline };