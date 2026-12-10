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
import type {
  ISqlStorage,
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
} from "../../../shared/storage/src/sqlStorage.ts";
import type { ISqliteExecutor } from "../adapters/executor.ts";

/**
 * Narrows a stored payload back into a restore record.
 *
 * @param value - Parsed payload. 파싱된 페이로드입니다.
 * @returns Whether the value looks like a restore record. 복원 레코드 형태인지 여부입니다.
 */
function isRestoreRecord(value: unknown): value is RestoreRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return "type" in value && typeof value.type === "string";
}

/** Queue state read back with the remaining record count. 남은 레코드 수와 함께 읽은 큐 상태입니다. */
type QueueState = {
  sourceRevision: number;
  total: number;
  appended: number;
  remaining: number;
};

/**
 * Reads the declared queue state.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @returns Queue state, or null when no restore was declared. 큐 상태이거나, 선언된 복원이 없으면 null입니다.
 */
async function readQueueState(
  db: ISqliteExecutor,
): Promise<QueueState | null> {
  const queueRows = await db.query<{
    source_revision: number | null;
    total_records: number | null;
    appended_records: number | null;
    declared_at: number | null;
  }>(
    "SELECT source_revision, total_records, appended_records, declared_at FROM restore_queue WHERE singleton = 1",
  );
  const queue = queueRows[0];
  if (!queue || queue.declared_at === null || queue.declared_at === undefined) {
    return null;
  }

  const remainingRows = await db.query<{ count: number }>(
    "SELECT COUNT(*) AS count FROM restore_records",
  );

  return {
    sourceRevision: Number(queue.source_revision ?? 0),
    total: Number(queue.total_records ?? 0),
    appended: Number(queue.appended_records ?? 0),
    remaining: Number(remainingRows[0]?.count ?? 0),
  };
}

/**
 * Creates the SQLite restore queue operations.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param storage - Storage the staged records are applied through. 스테이징된 레코드를 적용할 저장소입니다.
 * @returns The `restore` namespace of the driver. 드라이버의 `restore` 네임스페이스입니다.
 */
export function createSqliteRestore(
  db: ISqliteExecutor,
  storage: () => ISqlStorage,
) {
  const staging: RestoreStagingPort = {
    readBatch: async (
      afterSequence: number,
      limit: number,
    ): Promise<RestoreStagingBatch | null> => {
      const rows = await db.query<{ sequence_no: number; payload: string }>(
        "SELECT sequence_no, payload FROM restore_records WHERE sequence_no > ? ORDER BY sequence_no ASC LIMIT ?",
        [afterSequence, limit],
      );
      if (rows.length === 0) return null;

      const lastSequence = Number(rows[rows.length - 1].sequence_no);
      const records: RestoreRecord[] = rows.map((row) => {
        const parsed: unknown = JSON.parse(row.payload);
        if (!isRestoreRecord(parsed)) {
          throw new StoragePayloadError(
            "Staged restore record is not an object with a type",
          );
        }
        return parsed;
      });

      return { records, lastSequence };
    },

    remaining: async (): Promise<number> => {
      const rows = await db.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM restore_records",
      );
      return Number(rows[0]?.count ?? 0);
    },

    replaceBranchGraphs: async (input: {
      chatIds: readonly string[];
      branches: readonly RestoreBranchRow[];
      activeBranches: readonly { chatId: string; branchId: string }[];
    }): Promise<void> => {
      if (input.chatIds.length === 0) return;
      await db.transaction(async (tx) => {
        for (const chatId of input.chatIds) {
          await tx.execute(
            "DELETE FROM chat_active_branches WHERE chat_id = ?",
            [chatId],
          );
          await tx.execute(
            "DELETE FROM message_branch_links WHERE chat_id = ?",
            [chatId],
          );
          await tx.execute("DELETE FROM chat_branches WHERE chat_id = ?", [
            chatId,
          ]);
        }

        for (const branch of input.branches) {
          await tx.execute(
            `INSERT INTO chat_branches (chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(chat_id, id) DO UPDATE SET
               parent_branch_id = excluded.parent_branch_id,
               fork_message_id = excluded.fork_message_id,
               head_message_id = excluded.head_message_id,
               reason = excluded.reason,
               created_at = excluded.created_at`,
            [
              branch.chatId,
              branch.id,
              branch.parentBranchId,
              branch.forkMessageId,
              branch.headMessageId,
              branch.reason,
              branch.createdAt,
            ],
          );
        }

        for (const active of input.activeBranches) {
          await tx.execute(
            `INSERT INTO chat_active_branches (chat_id, branch_id)
             VALUES (?, ?)
             ON CONFLICT(chat_id) DO UPDATE SET branch_id = excluded.branch_id`,
            [active.chatId, active.branchId],
          );
        }
      });
    },

    upsertMessageBranchLinks: async (
      links: readonly RestoreMessageBranchLink[],
    ): Promise<void> => {
      if (links.length === 0) return;
      await db.transaction(async (tx) => {
        for (const link of links) {
          await tx.execute(
            `INSERT INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(chat_id, message_id) DO UPDATE SET
               parent_message_id = excluded.parent_message_id,
               origin_branch_id = excluded.origin_branch_id`,
            [
              link.chatId,
              link.messageId,
              link.parentMessageId,
              link.originBranchId,
            ],
          );
        }
      });
    },

    clearAll: async (): Promise<void> => {
      await db.execute("DELETE FROM restore_records");
    },
  };

  return {
    /**
     * Clears the previous queue and declares a new restore.
     *
     * @param input - Source revision and expected record count. 원본 리비전과 예상 레코드 수입니다.
     */
    begin: async (input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> => {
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
    },

    /**
     * Appends self-describing records to the queue.
     *
     * @param records - Records to stage. 스테이징할 레코드입니다.
     */
    append: async (records: readonly RestoreRecord[]): Promise<void> => {
      if (records.length === 0) return;
      await db.transaction(async (tx) => {
        for (const record of records) {
          await tx.execute("INSERT INTO restore_records (payload) VALUES (?)", [
            JSON.stringify(record),
          ]);
        }
        await tx.execute(
          "UPDATE restore_queue SET appended_records = appended_records + ? WHERE singleton = 1",
          [records.length],
        );
      });
    },

    /**
     * Applies every staged record through the ordinary domain write path.
     *
     * @param options - Optional progress reporter. 선택적 진행률 보고 함수입니다.
     * @returns Applied count and the resulting revision. 적용된 개수와 결과 리비전입니다.
     */
    apply: async (options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }): Promise<RestoreApplyResult> => {
      const state = await readQueueState(db);
      if (!state) {
        throw new StoragePayloadError("No restore was declared");
      }
      return await applyRestoreRecords(storage(), staging, {
        onProgress: options?.onProgress,
        batchRecords: RESTORE_APPLY_BATCH_RECORDS,
        sourceRevision: state.sourceRevision,
      });
    },

    /** Discards the remaining queue without applying it. 남은 큐를 적용 없이 버립니다. */
    abort: async (): Promise<void> => {
      await db.transaction(async (tx) => {
        await tx.execute("DELETE FROM restore_records");
        await tx.execute(
          "UPDATE restore_queue SET declared_at = NULL, total_records = 0, appended_records = 0, source_revision = 0 WHERE singleton = 1",
        );
      });
    },

    /**
     * Reads the queue state.
     *
     * @returns Queue state, or null when no restore was declared. 큐 상태이거나, 선언된 복원이 없으면 null입니다.
     */
    status: async (): Promise<RestoreStagingStatus | null> => {
      const state = await readQueueState(db);
      if (!state) return null;
      return {
        staged: state.remaining,
        applied: Math.max(0, state.appended - state.remaining),
        total: state.total,
        sourceRevision: state.sourceRevision,
      };
    },
  };
}
