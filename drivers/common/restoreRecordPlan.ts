"use strict";

import type { RestoreRecord } from "../../shared/storage/src/sqlStorage.ts";
import type { SqlCommit } from "../../shared/protocol/src/sqlCommit.ts";
import type { AuthorNoteRow } from "../../shared/protocol/src/authorNotes.ts";
import type { JsonObject } from "../../shared/protocol/json.ts";
import { parseJsonObject } from "../../shared/protocol/jsonValue.ts";
import { StoragePayloadError } from "./storageErrors.ts";

/** Records applied per `commit()` call. */
export const RESTORE_APPLY_BATCH_RECORDS = 500;

/** Branch graph operations of one batch, applied after its commit. */
export interface RestoreBranchPlan {
  create: Array<{ chatId: string; data: unknown }>;
  activate: Array<{ chatId: string; branchId: string }>;
}

/** Planned work of one restore batch. */
export interface RestoreBatchPlan {
  commit: SqlCommit;
  branches: RestoreBranchPlan;
  coldStorage: Array<{ key: string; value: string }>;
  authorNotes: {
    rows: AuthorNoteRow[];
    allowScriptWrite: boolean;
    clear: boolean;
  } | null;
  allowScriptWrite: boolean;
}

interface PlanOptions {
  baseRevision: number;
  clearDatabase: boolean;
  sourceRevision: number;
  authorNotesAlreadyCleared: boolean;
  allowScriptWrite: boolean;
}

interface PlanContext {
  plan: RestoreBatchPlan;
  options: PlanOptions;
  authorNoteRows: AuthorNoteRow[];
  authorNoteSettingsSeen: boolean;
  allowScriptWrite: boolean;
}

function requirePlainObject(value: unknown, label: string): object {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new StoragePayloadError(`restore ${label} data must be an object`);
  }
  return value;
}

function requireJsonObject(value: unknown, label: string): JsonObject {
  const parsed = parseJsonObject(value);
  if (!parsed) {
    throw new StoragePayloadError(`restore ${label} data must be a JSON object`);
  }
  return parsed;
}

function createPlan(options: PlanOptions): RestoreBatchPlan {
  return {
    commit: {
      baseRevision: options.baseRevision,
      replaceAll: options.clearDatabase,
      action: options.clearDatabase ? "restore" : "restore-batch",
      root: { upserts: [], deletes: [] },
      characters: [],
      chats: [],
      chatManifests: [],
      messages: [],
      messageManifests: [],
    },
    branches: { create: [], activate: [] },
    coldStorage: [],
    authorNotes: null,
    allowScriptWrite: options.allowScriptWrite,
  };
}

function applyMeta(
  record: Extract<RestoreRecord, { type: "meta" }>,
  context: PlanContext,
): void {
  if (
    context.options.sourceRevision > 0 &&
    record.revision !== context.options.sourceRevision
  ) {
    throw new StoragePayloadError(
      `Restore revision ${record.revision} does not match the declared source revision ${context.options.sourceRevision}`,
    );
  }
}

function applyPlugin(
  record: Extract<RestoreRecord, { type: "plugin" }>,
  context: PlanContext,
): void {
  const data = requireJsonObject(record.data, "plugin");
  const plugins = (context.plan.commit.plugins ??= {
    upserts: [],
    deletes: [],
    scripts: [],
    enabled: [],
  });
  plugins.upserts.push({
    id: record.id,
    position: record.position,
    data,
  });
  plugins.scripts ??= [];
  plugins.scripts.push({
    id: record.id,
    script: record.script,
  });
  if (typeof data.enabled === "boolean") {
    plugins.enabled ??= [];
    plugins.enabled.push({
      id: record.id,
      enabled: data.enabled,
    });
  }
}

function applyAuthorNote(
  record: Extract<RestoreRecord, { type: "author-note" }>,
  context: PlanContext,
): void {
  context.authorNoteRows.push({
    id: record.data.id,
    name: record.data.name,
    content: record.data.content,
    contentHash: record.data.contentHash,
    updatedAt: record.data.updatedAt,
  });
}

const handlers: {
  [K in RestoreRecord["type"]]: (
    record: RestoreRecord,
    context: PlanContext,
  ) => void;
} = {
  meta: (record, context) => {
    if (record.type === "meta") applyMeta(record, context);
  },
  setting: (record, context) => {
    if (record.type === "setting") {
      context.plan.commit.root.upserts.push({
        key: record.key,
        value: record.value,
      });
    }
  },
  "plugin-storage": (record, context) => {
    if (record.type !== "plugin-storage") return;
    context.plan.commit.pluginStorage ??= {
      upserts: [],
      deletes: [],
      clear: context.options.clearDatabase,
    };
    context.plan.commit.pluginStorage.upserts.push({
      key: record.key,
      value: record.value,
    });
  },
  preset: (record, context) => {
    if (record.type !== "preset") return;
    context.plan.commit.presets ??= { upserts: [], deletes: [] };
    context.plan.commit.presets.upserts.push({
      id: record.id,
      position: record.position,
      data: requirePlainObject(record.data, "preset"),
    });
  },
  module: (record, context) => {
    if (record.type !== "module") return;
    context.plan.commit.modules ??= { upserts: [], deletes: [] };
    context.plan.commit.modules.upserts.push({
      id: record.id,
      position: record.position,
      data: requirePlainObject(record.data, "module"),
    });
  },
  plugin: (record, context) => {
    if (record.type === "plugin") applyPlugin(record, context);
  },
  character: (record, context) => {
    if (record.type !== "character") return;
    context.plan.commit.characters.push({
      id: record.id,
      position: record.position,
      data: record.data,
    });
  },
  chat: (record, context) => {
    if (record.type !== "chat") return;
    context.plan.commit.chats.push({
      id: record.id,
      characterId: record.characterId,
      position: record.position,
      data: record.data,
    });
  },
  message: (record, context) => {
    if (record.type !== "message") return;
    context.plan.commit.messages.push({
      id: record.id,
      chatId: record.chatId,
      position: record.position,
      data: record.data,
    });
  },
  branch: (record, context) => {
    if (record.type !== "branch") return;
    context.plan.branches.create.push({
      chatId: record.chatId,
      data: record.data,
    });
  },
  "active-branch": (record, context) => {
    if (record.type !== "active-branch") return;
    context.plan.branches.activate.push({
      chatId: record.chatId,
      branchId: record.branchId,
    });
  },
  "author-note-settings": (record, context) => {
    if (record.type !== "author-note-settings") return;
    context.allowScriptWrite = record.allowScriptWrite;
    context.authorNoteSettingsSeen = true;
  },
  "author-note": (record, context) => {
    if (record.type === "author-note") applyAuthorNote(record, context);
  },
  "cold-storage": (record, context) => {
    if (record.type !== "cold-storage") return;
    context.plan.coldStorage.push({ key: record.key, value: record.value });
  },
};

function appendAuthorNotes(context: PlanContext): void {
  const { plan, authorNoteRows, options } = context;
  const clear = options.clearDatabase && !options.authorNotesAlreadyCleared;
  if (
    authorNoteRows.length === 0 &&
    !context.authorNoteSettingsSeen &&
    !clear
  ) {
    return;
  }

  plan.authorNotes = {
    rows: authorNoteRows,
    allowScriptWrite: context.allowScriptWrite,
    clear,
  };
  plan.commit.authorNotes = [
    {
      type: "restore",
      rows: authorNoteRows,
      allowScriptWrite: context.allowScriptWrite,
      clear,
    },
  ];
}

/** Plans the writes for one batch of staged records. */
export function planRestoreBatch(
  records: readonly RestoreRecord[],
  options: PlanOptions,
): RestoreBatchPlan {
  const plan = createPlan(options);
  const context: PlanContext = {
    plan,
    options,
    authorNoteRows: [],
    authorNoteSettingsSeen: false,
    allowScriptWrite: options.allowScriptWrite,
  };

  for (const record of records) handlers[record.type](record, context);

  plan.allowScriptWrite = context.allowScriptWrite;
  appendAuthorNotes(context);
  return plan;
}
