import type { Message } from "./domain/database.ts";
import type { ChatFields } from "./domain/chat.ts";
import { z } from "zod";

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

const legacyBranchScriptStateValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

const legacyBranchScriptStateSchema = z.record(
  z.string(),
  legacyBranchScriptStateValueSchema,
);
export type LegacyBranchScriptState = z.infer<
  typeof legacyBranchScriptStateSchema
>;

const legacyBranchGlobalVariablesSchema = z.record(z.string(), z.string());
export type LegacyBranchGlobalVariables = z.infer<
  typeof legacyBranchGlobalVariablesSchema
>;

const legacyBranchMessageInputSchema = z.strictObject({
  chatId: z.string().optional(),
  role: z.enum(["user", "char"]).optional(),
  data: z.string().optional(),
  saying: z.string().optional(),
  time: z.number().optional(),
  name: z.string().optional(),
});
export type LegacyBranchMessageInput = z.infer<
  typeof legacyBranchMessageInputSchema
>;

const legacyBranchMessageListSchema = z.array(legacyBranchMessageInputSchema);

const legacyBranchRecordFields = {
  parentBranchId: z.string().optional(),
  reason: z.string().optional(),
  createdAt: z.union([z.number(), z.string()]).optional(),
  useLocallySetGlobalVariables: z.boolean().optional(),
};
const legacyBranchRecordSchema = z.strictObject({
  ...legacyBranchRecordFields,
  id: z.string().min(1),
});

const legacyBranchEntrySchema = z.strictObject({
  ...legacyBranchRecordFields,
  id: z.string().min(1).optional(),
});
export type LegacyBranchEntry = z.infer<typeof legacyBranchEntrySchema>;

const legacyBranchStateSchema = z.strictObject({
  branches: z.array(legacyBranchEntrySchema).optional(),
  activeBranchId: z.string().optional(),
  baseMessageIndex: z.number().optional(),
});
export type LegacyBranchState = z.infer<typeof legacyBranchStateSchema>;

export const legacyBranchInputSchema = z.strictObject({
  id: z.string().min(1),
  parentBranchId: z.string().optional(),
  reason: z.string(),
  createdAt: z.union([z.number(), z.string()]).optional(),
  messages: z.array(legacyBranchMessageInputSchema).optional(),
  scriptstate: legacyBranchScriptStateSchema.optional(),
  GLGlobalVariables: legacyBranchGlobalVariablesSchema.optional(),
  useLocallySetGlobalVariables: z.boolean().optional(),
});
export type LegacyBranchInput = z.infer<typeof legacyBranchInputSchema>;

export const legacyBranchChatInputSchema = z.strictObject({
  id: z.string().optional(),
  message: z.array(legacyBranchMessageInputSchema).optional(),
  branchState: legacyBranchStateSchema.nullable().optional(),
});
export type LegacyBranchChatInput = z.infer<typeof legacyBranchChatInputSchema>;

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

function messageList(value: unknown): LegacyBranchMessageInput[] {
  if (!Array.isArray(value)) return [];
  return legacyBranchMessageListSchema.parse(value);
}

function parseBranchState(
  value: object | null | undefined,
): LegacyBranchState | null {
  if (!value) return null;
  const parsed = legacyBranchStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function materializeLegacyTimeline(
  chat: LegacyBranchChatInput,
  branch: LegacyBranchInput,
): LegacyBranchMessageInput[] {
  const state = parseBranchState(chat.branchState);
  const messages = messageList(chat.message);
  if (!state || state.activeBranchId === branch.id) {
    return cloneValue(messages);
  }
  const base = state.baseMessageIndex ?? -1;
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

function collectBranch(value: unknown): LegacyBranchInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const parsed = legacyBranchRecordSchema.safeParse(value);
  if (!parsed.success) return null;
  const scriptstate = parseScriptState(property(value, "scriptstate"));
  const globals = parseGlobalVariables(
    property(value, "GLGlobalVariables"),
  );
  return {
    id: parsed.data.id,
    parentBranchId: parsed.data.parentBranchId,
    reason: parsed.data.reason ?? "",
    createdAt: parsed.data.createdAt,
    useLocallySetGlobalVariables: parsed.data.useLocallySetGlobalVariables,
    messages: messageList(property(value, "messages")),
    ...(scriptstate === undefined ? {} : { scriptstate }),
    ...(globals === undefined ? {} : { GLGlobalVariables: globals }),
  };
}

function collectBranches(state: LegacyBranchState | null): LegacyBranchInput[] {
  const branches = state?.branches ?? [];
  const result: LegacyBranchInput[] = [];
  for (const branch of branches) {
    const parsed = collectBranch(branch);
    if (parsed) result.push(parsed);
  }
  return result;
}

function parseMessage(value: LegacyBranchMessageInput): Message | null {
  const role = value.role;
  const data = value.data;
  if ((role !== "user" && role !== "char") || typeof data !== "string") {
    return null;
  }
  return {
    illustrations: [],
    role,
    data,
    saying: typeof value.saying === "string" ? value.saying : "",
    chatId: typeof value.chatId === "string" ? value.chatId : "",
    time: typeof value.time === "number" ? value.time : 0,
    generationInfo: {},
    promptInfo: {},
    name: typeof value.name === "string" ? value.name : "",
    otherUser: false,
    disabled: false,
    isComment: false,
  };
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
  const parsed = legacyBranchScriptStateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function parseGlobalVariables(
  value: unknown,
): NonNullable<ChatFields["GLGlobalVariables"]> | undefined {
  const parsed = legacyBranchGlobalVariablesSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function runtimeState(branch: LegacyBranchInput): LegacyBranchRuntimeState {
  const result: LegacyBranchRuntimeState = {};
  if (branch.scriptstate !== undefined) result.scriptstate = branch.scriptstate;
  if (branch.GLGlobalVariables !== undefined) {
    result.GLGlobalVariables = branch.GLGlobalVariables;
  }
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