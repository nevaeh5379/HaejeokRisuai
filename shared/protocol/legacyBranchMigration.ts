import type { Message } from "./domain/database.ts";
import type { ChatFields } from "./domain/chat.ts";
import type { JsonValue } from "./json.ts";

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

"use strict";

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function messageSignature(message: unknown): string {
  const cloned: { chatId?: string } = { ...((message ?? {}) as { chatId?: string }) };
  delete cloned.chatId;
  return JSON.stringify(cloned, (key: string, value: unknown) =>
    value === undefined ? "__RISU_UNDEFINED__" : value,
  );
}

function messageList(value: unknown): LegacyBranchMessageInput[] {
  return Array.isArray(value) ? (value as LegacyBranchMessageInput[]) : [];
}

function materializeLegacyTimeline(
  chat: LegacyBranchChatInput,
  branch: LegacyBranchInput,
): LegacyBranchMessageInput[];
function materializeLegacyTimeline(
  chat: LegacyBranchChatInput,
  branch: LegacyBranchInput,
): LegacyBranchMessageInput[] {
  const state = chat.branchState as
    | {
        baseMessageIndex?: unknown;
        activeBranchId?: unknown;
      }
    | null
    | undefined;
  const messages = messageList(chat.message);
  if (!state || branch.id === state.activeBranchId) {
    return cloneValue(messages);
  }
  const base =
    typeof state.baseMessageIndex === "number" ? state.baseMessageIndex : -1;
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

function buildLegacyBranchMigrationPlan(
  chat: LegacyBranchChatInput,
  idFactory: () => string,
): LegacyBranchMigrationPlan | null;
function buildLegacyBranchMigrationPlan(
  chat: LegacyBranchChatInput,
  idFactory: () => string,
): LegacyBranchMigrationPlan | null {
  const state = chat?.branchState as
    | {
        branches?: JsonValue[];
        activeBranchId?: unknown;
      }
    | null
    | undefined;
  const sourceBranches = (state?.branches ?? []).flatMap((branch) => {
    const objectValue =
      branch && typeof branch === "object" && !Array.isArray(branch)
        ? (branch as unknown as LegacyBranchInput)
        : undefined;
    return objectValue && typeof objectValue.id === "string" && objectValue.id
      ? [objectValue]
      : [];
  });
  if (!chat?.id || sourceBranches.length <= 1) return null;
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
  const nodeVariants = new Map<string, string>();
  const usedIds = new Set<string>();
  const messages = new Map<string, LegacyBranchMigrationMessage>();
  const links = new Map<string, LegacyBranchMigrationLink>();

  const resolveNode = (
    branchId: string,
    message: LegacyBranchMessageInput | undefined,
    parentMessageId: string | undefined,
    position: number,
  ): string => {
    const rawId =
      typeof message?.chatId === "string" && message.chatId
        ? message.chatId
        : null;
    const signature = messageSignature(message);
    const variantKey = `${rawId || "__NO_ID__"}\u0000${parentMessageId || "__ROOT__"}\u0000${signature}`;
    let resolvedId = nodeVariants.get(variantKey);
    if (!resolvedId) {
      if (rawId && !usedIds.has(rawId)) resolvedId = rawId;
      else {
        do resolvedId = idFactory();
        while (!resolvedId || usedIds.has(resolvedId));
      }

      usedIds.add(resolvedId);
      nodeVariants.set(variantKey, resolvedId);
      const stored: LegacyBranchMessageInput = {
        ...cloneValue(message ?? {}),
        chatId: resolvedId,
      };
      messages.set(resolvedId, {
        id: resolvedId,
        position,
        data: stored as Message,
      });
      links.set(resolvedId, {
        messageId: resolvedId,
        parentMessageId: parentMessageId || undefined,
        originBranchId: branchId,
      });
    }
    return resolvedId;
  };

  for (const branch of ordered) {
    const timeline = materializeLegacyTimeline(chat, branch);
    const path: string[] = [];
    let parentMessageId: string | undefined;
    for (let position = 0; position < timeline.length; position++) {
      const resolvedId = resolveNode(
        branch.id,
        timeline[position],
        parentMessageId,
        position,
      );
      path.push(resolvedId);
      parentMessageId = resolvedId;
    }
    paths.set(branch.id, path);
  }

  const rows: LegacyBranchMigrationBranch[] = ordered.map((branch) => {
    let parentBranchId =
      branch.parentBranchId && branchIds.has(branch.parentBranchId)
        ? branch.parentBranchId
        : undefined;
    if (branch.id === root.id) parentBranchId = undefined;
    else if (!parentBranchId) parentBranchId = root.id;
    const path = paths.get(branch.id) ?? [];
    const parentPath = parentBranchId ? paths.get(parentBranchId) ?? [] : [];
    let common = 0;
    while (
      common < path.length &&
      common < parentPath.length &&
      path[common] === parentPath[common]
    ) {
      common++;
    }
    const forkMessageId = common > 0 ? path[common - 1] : undefined;
    return {
      id: branch.id,
      parentBranchId,
      forkMessageId,
      headMessageId: path.at(-1),
      reason:
        branch.id === root.id
          ? "root"
          : branch.reason === "reroll"
            ? "reroll"
            : "manual",
      createdAt: Number(branch.createdAt || 0),
      runtimeState: {
        ...(Object.prototype.hasOwnProperty.call(branch, "scriptstate")
          ? {
              scriptstate: cloneValue(branch.scriptstate) as NonNullable<
                ChatFields["scriptstate"]
              >,
            }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(branch, "GLGlobalVariables")
          ? {
              GLGlobalVariables: cloneValue(branch.GLGlobalVariables) as NonNullable<
                ChatFields["GLGlobalVariables"]
              >,
            }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(
          branch,
          "useLocallySetGlobalVariables",
        )
          ? {
              useLocallySetGlobalVariables:
                branch.useLocallySetGlobalVariables,
            }
          : {}),
      },
    };
  });

  const activeBranchId =
    typeof state?.activeBranchId === "string" &&
    branchIds.has(state.activeBranchId)
      ? state.activeBranchId
      : root.id;
  return {
    chatId: chat.id,
    activeBranchId,
    branches: rows,
    messages: [...messages.values()],
    links: [...links.values()],
  };
}

export { buildLegacyBranchMigrationPlan, materializeLegacyTimeline };
