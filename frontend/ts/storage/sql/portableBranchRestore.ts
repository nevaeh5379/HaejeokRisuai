import type { Message } from "@risuai/protocol/domain/database.ts";
import type {
  PortableBranchGraph,
  PortableBranchGraphMap,
} from "@risuai/backup-core/format/portableBranches";
import { portableBranchPath } from "@risuai/backup-core/format/portableBranches";
import { z } from "zod";
import { createEmptySqlCommit, sqlMessageData } from "./sqlCommit";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

type Branch = PortableBranchGraph["branches"][number];

const portableMessageSchema = z.looseObject({
  role: z.enum(["user", "char"]),
  data: z.string(),
  id: z.string().optional(),
  chatId: z.string().optional(),
  otherUser: z.boolean().optional(),
  disabled: z.union([z.boolean(), z.literal("allBefore")]).optional(),
  isComment: z.boolean().optional(),
});

function firstBranch(graph: PortableBranchGraph): Branch | undefined {
  return graph.branches.length > 0 ? graph.branches[0] : undefined;
}

function sourceRoot(graph: PortableBranchGraph): Branch | undefined {
  const ids = new Set(graph.branches.map((branch) => branch.id));
  return (
    graph.branches.find((branch) => branch.reason === "root") ??
    graph.branches.find(
      (branch) => !branch.parentBranchId || !ids.has(branch.parentBranchId),
    ) ??
    firstBranch(graph)
  );
}

function parentFirstBranches(graph: PortableBranchGraph): Branch[] {
  const byId = new Map(graph.branches.map((branch) => [branch.id, branch]));
  const ordered: Branch[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (branch: Branch) => {
    if (visited.has(branch.id) || visiting.has(branch.id)) return;
    visiting.add(branch.id);
    if (branch.parentBranchId) {
      const parent = byId.get(branch.parentBranchId);
      if (parent) visit(parent);
    }
    visiting.delete(branch.id);
    visited.add(branch.id);
    ordered.push(branch);
  };
  [...graph.branches]
    .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0))
    .forEach(visit);
  return ordered;
}

function parsePathMessages(graph: PortableBranchGraph, branchId: string): Message[] {
  const messages: Message[] = [];
  for (const item of portableBranchPath(graph, branchId)) {
    const parsed = portableMessageSchema.safeParse(item);
    if (!parsed.success) continue;
    const { chatId: legacyId, id: directId, otherUser, disabled, isComment, ...rest } = parsed.data;
    const id = directId ?? legacyId ?? "";
    messages.push({
      ...rest,
      id,
      otherUser: otherUser ?? false,
      disabled: disabled ?? false,
      isComment: isComment ?? false,
    });
  }
  return messages;
}

function collectStoredMessageIds(
  graph: PortableBranchGraph,
  rootId: string,
): Set<string> {
  const storedMessageIds = new Set<string>();
  for (const message of parsePathMessages(graph, rootId)) {
    if (message.id) storedMessageIds.add(message.id);
  }
  return storedMessageIds;
}

function resolveTargetRoot(existing: Branch[], chatId: string): Branch {
  const fallback = existing.length > 0 ? existing[0] : undefined;
  const targetRoot =
    existing.find((branch) => branch.reason === "root") ?? fallback;
  if (!targetRoot) {
    throw new Error(`Restored chat has no SQL root branch: ${chatId}`);
  }
  return targetRoot;
}

interface BranchRestoreContext {
  storage: ISqlStorage;
  chatId: string;
  graph: PortableBranchGraph;
  rootId: string;
  targetRootId: string;
  idMap: Map<string, string>;
  existingIds: Set<string>;
  storedMessageIds: Set<string>;
}

function resolveParentBranchId(
  branch: Branch,
  context: BranchRestoreContext,
): string {
  const parentBranchId = branch.parentBranchId
    ? context.idMap.get(branch.parentBranchId)
    : context.targetRootId;
  if (!parentBranchId) {
    throw new Error(`Missing parent branch while restoring ${branch.id}`);
  }
  return parentBranchId;
}

function collectBranchSuffix(
  path: Message[],
  forkMessageId: string | undefined,
  storedMessageIds: Set<string>,
): {
  forkIndex: number;
  suffix: Array<{ message: Message; id: string }>;
} {
  const forkIndex = forkMessageId
    ? path.findIndex((message) => message.id === forkMessageId)
    : -1;
  const suffix: Array<{ message: Message; id: string }> = [];
  for (const message of path.slice(forkIndex + 1)) {
    const id = message.id;
    if (id && !storedMessageIds.has(id)) suffix.push({ message, id });
  }
  return { forkIndex, suffix };
}

async function commitBranchSuffix(
  context: BranchRestoreContext,
  forkIndex: number,
  suffix: Array<{ message: Message; id: string }>,
): Promise<void> {
  if (suffix.length === 0) return;
  const commit = createEmptySqlCommit(
    context.storage.getRevision(),
    "restore-branch-graph",
  );
  commit.messages.push(
    ...suffix.map(({ message, id }, index) => ({
      id,
      chatId: context.chatId,
      position: forkIndex + 1 + index,
      data: sqlMessageData(message),
    })),
  );
  await context.storage.commit(commit);
  for (const { id } of suffix) context.storedMessageIds.add(id);
}

async function restoreSingleBranch(
  context: BranchRestoreContext,
  branch: Branch,
): Promise<void> {
  if (branch.id === context.rootId) return;
  const parentBranchId = resolveParentBranchId(branch, context);
  let targetBranchId = branch.id;
  if (context.existingIds.has(targetBranchId)) {
    targetBranchId = crypto.randomUUID();
  }
  const created = await context.storage.branch.create({
    id: targetBranchId,
    chatId: context.chatId,
    parentBranchId,
    forkMessageId: branch.forkMessageId,
    reason: branch.reason === "reroll" ? "reroll" : "manual",
    createdAt: Number(branch.createdAt || 0),
  });
  context.existingIds.add(created.id);
  context.idMap.set(branch.id, created.id);

  const path = parsePathMessages(context.graph, branch.id);
  const { forkIndex, suffix } = collectBranchSuffix(
    path,
    branch.forkMessageId,
    context.storedMessageIds,
  );
  await commitBranchSuffix(context, forkIndex, suffix);
}

export async function restorePortableChatBranchGraph(
  storage: ISqlStorage,
  chatId: string,
  graph: PortableBranchGraph,
): Promise<void> {
  if (!Array.isArray(graph.branches) || graph.branches.length <= 1) return;
  const root = sourceRoot(graph);
  if (!root) return;

  const existing = await storage.branch.list(chatId);
  const targetRoot = resolveTargetRoot(existing, chatId);
  const context: BranchRestoreContext = {
    storage,
    chatId,
    graph,
    rootId: root.id,
    targetRootId: targetRoot.id,
    idMap: new Map<string, string>([[root.id, targetRoot.id]]),
    existingIds: new Set(existing.map((branch) => branch.id)),
    storedMessageIds: collectStoredMessageIds(graph, root.id),
  };

  for (const branch of parentFirstBranches(graph)) {
    await restoreSingleBranch(context, branch);
  }

  const targetActive = graph.activeBranchId
    ? context.idMap.get(graph.activeBranchId)
    : targetRoot.id;
  await storage.branch.activate(chatId, targetActive ?? targetRoot.id);
}

export async function restorePortableDatabaseBranchGraphs(
  storage: ISqlStorage,
  graphs: PortableBranchGraphMap,
): Promise<void> {
  for (const [chatId, graph] of Object.entries(graphs)) {
    await restorePortableChatBranchGraph(storage, chatId, graph);
  }
}
