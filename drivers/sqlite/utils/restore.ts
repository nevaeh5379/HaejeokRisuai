"use strict";

import {
  applyRestoreRecords,
  type RestoreBranchRow,
  type RestoreMessageBranchLink,
  type RestoreStagingBatch,
  type RestoreStagingPort,
} from "../../common/restoreApply.ts";
import { RESTORE_APPLY_BATCH_RECORDS } from "../../common/restoreRecords.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { restoreRecordSchema } from "../../common/domainSchemas.ts";
import type {
  ISqlStorage,
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
} from "../../../shared/storage/src/sqlStorage.ts";
import { z } from "zod";
import {
  executeStatements,
  queryRows,
  type ISqliteExecutor,
  type SqliteBatchStatement,
} from "../adapters/executor.ts";
import { countRowSchema } from "./rowSchemas.ts";

const restoreQueueRowSchema = z.object({
  source_revision: z.number().nullable(),
  total_records: z.number().nullable(),
  appended_records: z.number().nullable(),
  declared_at: z.number().nullable(),
});

const restoreRecordRowSchema = z.object({
  sequence_no: z.number(),
  payload: z.string(),
});

function parseRestoreRecord(value: unknown): RestoreRecord | null {
  const parsed = restoreRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Queue state read back with the remaining record count. */
type QueueState = {
  sourceRevision: number;
  total: number;
  appended: number;
  remaining: number;
};

async function readQueueState(
  db: ISqliteExecutor,
): Promise<QueueState | null> {
  const queueRows = await queryRows(
    db,
    restoreQueueRowSchema,
    "SELECT source_revision, total_records, appended_records, declared_at FROM restore_queue WHERE singleton = 1",
  );
  const queue = queueRows.at(0);
  if (!queue || queue.declared_at === null) return null;

  const remainingRows = await queryRows(
    db,
    countRowSchema,
    "SELECT COUNT(*) AS count FROM restore_records",
  );

  return {
    sourceRevision: Number(queue.source_revision ?? 0),
    total: Number(queue.total_records ?? 0),
    appended: Number(queue.appended_records ?? 0),
    remaining: Number(remainingRows[0]?.count ?? 0),
  };
}

async function deleteChatBranches(
  db: ISqliteExecutor,
  chatIds: readonly string[],
): Promise<void> {
  const statements: SqliteBatchStatement[] = [];
  for (const chatId of chatIds) {
    statements.push(
      { sql: "DELETE FROM chat_active_branches WHERE chat_id = ?", params: [chatId] },
      { sql: "DELETE FROM message_branch_links WHERE chat_id = ?", params: [chatId] },
      { sql: "DELETE FROM chat_branches WHERE chat_id = ?", params: [chatId] },
    );
  }
  await executeStatements(db, statements);
}

async function insertBranchRows(
  db: ISqliteExecutor,
  branches: readonly RestoreBranchRow[],
): Promise<void> {
  const statements: SqliteBatchStatement[] = branches.map((branch) => ({
    sql: `INSERT INTO chat_branches (chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(chat_id, id) DO UPDATE SET
         parent_branch_id = excluded.parent_branch_id,
         fork_message_id = excluded.fork_message_id,
         head_message_id = excluded.head_message_id,
         reason = excluded.reason,
         created_at = excluded.created_at`,
    params: [
      branch.chatId,
      branch.id,
      branch.parentBranchId,
      branch.forkMessageId,
      branch.headMessageId,
      branch.reason,
      branch.createdAt,
    ],
  }));
  await executeStatements(db, statements);
}

async function insertActiveBranches(
  db: ISqliteExecutor,
  activeBranches: readonly { chatId: string; branchId: string }[],
): Promise<void> {
  const statements: SqliteBatchStatement[] = activeBranches.map((active) => ({
    sql: `INSERT INTO chat_active_branches (chat_id, branch_id)
       VALUES (?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET branch_id = excluded.branch_id`,
    params: [active.chatId, active.branchId],
  }));
  await executeStatements(db, statements);
}

async function readRestoreBatch(
  db: ISqliteExecutor,
  afterSequence: number,
  limit: number,
): Promise<RestoreStagingBatch | null> {
  const rows = await queryRows(
    db,
    restoreRecordRowSchema,
    "SELECT sequence_no, payload FROM restore_records WHERE sequence_no > ? ORDER BY sequence_no ASC LIMIT ?",
    [afterSequence, limit],
  );
  if (rows.length === 0) return null;

  const lastSequence = Number(rows[rows.length - 1].sequence_no);
  const records: RestoreRecord[] = rows.map((row) => {
    const record = parseRestoreRecord(JSON.parse(row.payload));
    if (!record) {
      throw new StoragePayloadError(
        "Staged restore record is not an object with a type",
      );
    }
    return record;
  });
  return { records, lastSequence };
}

async function upsertMessageBranchLinks(
  db: ISqliteExecutor,
  links: readonly RestoreMessageBranchLink[],
): Promise<void> {
  if (links.length === 0) return;
  const statements: SqliteBatchStatement[] = links.map((link) => ({
    sql: `INSERT INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(chat_id, message_id) DO UPDATE SET
           parent_message_id = excluded.parent_message_id,
           origin_branch_id = excluded.origin_branch_id`,
    params: [
      link.chatId,
      link.messageId,
      link.parentMessageId,
      link.originBranchId,
    ],
  }));
  await db.transaction(async (tx) => {
    await executeStatements(tx, statements);
  });
}

function createStagingPort(db: ISqliteExecutor): RestoreStagingPort {
  return {
    readBatch: (afterSequence, limit) =>
      readRestoreBatch(db, afterSequence, limit),

    remaining: async (): Promise<number> => {
      const rows = await queryRows(
        db,
        countRowSchema,
        "SELECT COUNT(*) AS count FROM restore_records",
      );
      return Number(rows[0]?.count ?? 0);
    },

    replaceBranchGraphs: async (input) => {
      if (input.chatIds.length === 0) return;
      await db.transaction(async (tx) => {
        await deleteChatBranches(tx, input.chatIds);
        await insertBranchRows(tx, input.branches);
        await insertActiveBranches(tx, input.activeBranches);
      });
    },

    upsertMessageBranchLinks: (links) =>
      upsertMessageBranchLinks(db, links),

    clearAll: async (): Promise<void> => {
      await db.execute("DELETE FROM restore_records");
    },
  };
}

async function beginRestore(
  db: ISqliteExecutor,
  input: { sourceRevision: number; recordCount: number },
): Promise<void> {
  if (
    !Number.isSafeInteger(input.sourceRevision) ||
    input.sourceRevision < 0
  ) {
    throw new StoragePayloadError(
      "restore source revision must be a non-negative integer",
    );
  }
  await db.transaction(async (tx) => {
    await tx.execute("DELETE FROM restore_records");
    await tx.execute(
      "INSERT INTO restore_queue (singleton, source_revision, total_records, appended_records, declared_at) VALUES (1, ?, ?, 0, ?) ON CONFLICT (singleton) DO UPDATE SET source_revision = excluded.source_revision, total_records = excluded.total_records, appended_records = 0, declared_at = excluded.declared_at",
      [input.sourceRevision, input.recordCount, Date.now()],
    );
  });
}

async function appendRestoreRecords(
  db: ISqliteExecutor,
  records: readonly RestoreRecord[],
): Promise<void> {
  if (records.length === 0) return;
  const statements: SqliteBatchStatement[] = records.map((record) => ({
    sql: "INSERT INTO restore_records (payload) VALUES (?)",
    params: [JSON.stringify(record)],
  }));
  statements.push({
    sql: "UPDATE restore_queue SET appended_records = appended_records + ? WHERE singleton = 1",
    params: [records.length],
  });
  await db.transaction(async (tx) => {
    await executeStatements(tx, statements);
  });
}

async function applyRestoredRecords(
  db: ISqliteExecutor,
  storage: () => ISqlStorage,
  staging: RestoreStagingPort,
  options?: { onProgress?: (progress: RestoreApplyProgress) => void },
): Promise<RestoreApplyResult> {
  const state = await readQueueState(db);
  if (!state) throw new StoragePayloadError("No restore was declared");
  return applyRestoreRecords(storage(), staging, {
    onProgress: options?.onProgress,
    batchRecords: RESTORE_APPLY_BATCH_RECORDS,
    sourceRevision: state.sourceRevision,
  });
}

async function abortRestore(db: ISqliteExecutor): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute("DELETE FROM restore_records");
    await tx.execute(
      "UPDATE restore_queue SET declared_at = NULL, total_records = 0, appended_records = 0, source_revision = 0 WHERE singleton = 1",
    );
  });
}

async function readRestoreStatus(
  db: ISqliteExecutor,
): Promise<RestoreStagingStatus | null> {
  const state = await readQueueState(db);
  if (!state) return null;
  return {
    staged: state.remaining,
    applied: Math.max(0, state.appended - state.remaining),
    total: state.total,
    sourceRevision: state.sourceRevision,
  };
}

/** Creates the SQLite restore queue operations. */
export function createSqliteRestore(
  db: ISqliteExecutor,
  storage: () => ISqlStorage,
) {
  const staging = createStagingPort(db);
  return {
    begin: (input: { sourceRevision: number; recordCount: number }) =>
      beginRestore(db, input),
    append: (records: readonly RestoreRecord[]) =>
      appendRestoreRecords(db, records),
    apply: (options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }) => applyRestoredRecords(db, storage, staging, options),
    abort: () => abortRestore(db),
    status: () => readRestoreStatus(db),
  };
}
