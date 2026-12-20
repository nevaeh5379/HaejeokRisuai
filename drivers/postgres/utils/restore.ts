"use strict";

import { sql, type Kysely } from "kysely";
import {
  applyRestoreRecords,
  type RestoreBranchRow,
  type RestoreMessageBranchLink,
  type RestoreStagingBatch,
  type RestoreStagingPort,
} from "../../common/restoreApply.ts";
import { RESTORE_APPLY_BATCH_RECORDS } from "../../common/restoreRecords.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { parse } from "valibot";
import { jsonObjectSchema } from "../../common/valueSchema.ts";
import { decodeJsonValue, encodeJsonValue } from "../jsonCodec.ts";
import type { PostgresDatabase } from "../type.ts";
import type {
  ISqlStorage,
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
} from "../../../shared/storage/src/sqlStorage.ts";

const QUEUE_TABLE = "system.restore_queue" as const;
const RECORDS_TABLE = "system.restore_records" as const;

/**
 * Parses a stored payload back into a restore record.
 *
 * Payloads are written from typed records, so only the shape is re-checked here;
 * the field-level validation happened at `append()`.
 * 저장된 페이로드를 복원 레코드로 좁힙니다. 페이로드는 타입이 있는 레코드에서
 * 기록되므로 여기서는 형태만 다시 확인하며, 필드 단위 검증은 `append()`에서
 * 이미 끝났습니다.
 *
 * @param value - Decoded payload. 디코딩된 페이로드입니다.
 * @returns The parsed record, or null when the shape does not match. 형태가 맞지 않으면 null입니다.
 */
function parseRestoreRecord(value: unknown): RestoreRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!("type" in value) || typeof value.type !== "string") return null;
  return parse(jsonObjectSchema<RestoreRecord>(), value);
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
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @returns Queue state, or null when no restore was declared. 큐 상태이거나, 선언된 복원이 없으면 null입니다.
 */
async function readQueueState(
  db: Kysely<PostgresDatabase>,
): Promise<QueueState | null> {
  const queue = await db
    .selectFrom(QUEUE_TABLE)
    .select([
      "source_revision",
      "total_records",
      "appended_records",
      "declared_at",
    ])
    .where("singleton", "=", true)
    .executeTakeFirst();
  if (!queue || queue.declared_at === null) return null;

  const remainingRow = await db
    .selectFrom(RECORDS_TABLE)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirst();

  return {
    sourceRevision: Number(queue.source_revision ?? 0),
    total: Number(queue.total_records ?? 0),
    appended: Number(queue.appended_records ?? 0),
    remaining: Number(remainingRow?.count ?? 0),
  };
}

/**
 * Reads the next staged batch strictly after `afterSequence`.
 * `afterSequence`보다 큰 시퀀스의 다음 스테이징 배치를 읽습니다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param afterSequence - Cursor sequence number. 시작 커서 시퀀스 번호입니다.
 * @param limit - Maximum records to read. 읽을 최대 레코드 수입니다.
 * @returns The batch with its last sequence, or null when empty. 마지막 시퀀스를 포함한 배치이거나, 비었으면 null입니다.
 */
async function readRestoreBatch(
  db: Kysely<PostgresDatabase>,
  afterSequence: number,
  limit: number,
): Promise<RestoreStagingBatch | null> {
  const rows = await db
    .selectFrom(RECORDS_TABLE)
    .select(["sequence_no", "payload"])
    .where("sequence_no", ">", String(afterSequence))
    .orderBy("sequence_no", "asc")
    .limit(limit)
    .execute();
  if (rows.length === 0) return null;

  const lastSequence = Number(rows[rows.length - 1].sequence_no);
  const records: RestoreRecord[] = rows.map((row) => {
    const decoded = decodeJsonValue(row.payload);
    const record = parseRestoreRecord(decoded);
    if (record === null) {
      throw new StoragePayloadError(
        "Staged restore record is not an object with a type",
      );
    }
    return record;
  });

  return { records, lastSequence };
}

/** Counts the remaining staged records. 남은 스테이징 레코드 수입니다. */
async function restoreRemainingCount(
  db: Kysely<PostgresDatabase>,
): Promise<number> {
  const row = await db
    .selectFrom(RECORDS_TABLE)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirst();
  return Number(row?.count ?? 0);
}

/** Branch graph input of one restore apply step. */
type RestoreBranchGraphInput = {
  chatIds: readonly string[];
  branches: readonly RestoreBranchRow[];
  activeBranches: readonly { chatId: string; branchId: string }[];
};

/** Replaces the branch graphs of the affected chats. 영향받은 채팅의 브랜치 그래프를 교체합니다. */
async function replaceRestoreBranchGraphs(
  db: Kysely<PostgresDatabase>,
  input: RestoreBranchGraphInput,
): Promise<void> {
  if (input.chatIds.length === 0) return;
  const chatIds = [...input.chatIds];
  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom("chat.active_branches")
      .where("chat_id", "in", chatIds)
      .execute();
    await trx
      .deleteFrom("chat.message_branch_links")
      .where("chat_id", "in", chatIds)
      .execute();
    await trx
      .deleteFrom("chat.branches")
      .where("chat_id", "in", chatIds)
      .execute();

    for (const branch of input.branches) {
      await trx
        .insertInto("chat.branches")
        .values({
          chat_id: branch.chatId,
          id: branch.id,
          parent_branch_id: branch.parentBranchId,
          fork_message_id: branch.forkMessageId,
          head_message_id: branch.headMessageId,
          reason: branch.reason,
          created_at: String(branch.createdAt),
        })
        .onConflict((oc) =>
          oc.columns(["chat_id", "id"]).doUpdateSet({
            parent_branch_id: branch.parentBranchId,
            fork_message_id: branch.forkMessageId,
            head_message_id: branch.headMessageId,
            reason: branch.reason,
            created_at: String(branch.createdAt),
          }),
        )
        .execute();
    }

    for (const active of input.activeBranches) {
      await trx
        .insertInto("chat.active_branches")
        .values({
          chat_id: active.chatId,
          branch_id: active.branchId,
        })
        .onConflict((oc) =>
          oc.column("chat_id").doUpdateSet({
            branch_id: active.branchId,
          }),
        )
        .execute();
    }
  });
}

/** Upserts the message-to-branch links of one restore apply step. */
async function upsertRestoreMessageBranchLinks(
  db: Kysely<PostgresDatabase>,
  links: readonly RestoreMessageBranchLink[],
): Promise<void> {
  if (links.length === 0) return;
  await db.transaction().execute(async (trx) => {
    for (const link of links) {
      await trx
        .insertInto("chat.message_branch_links")
        .values({
          chat_id: link.chatId,
          message_id: link.messageId,
          parent_message_id: link.parentMessageId,
          origin_branch_id: link.originBranchId,
        })
        .onConflict((oc) =>
          oc.columns(["chat_id", "message_id"]).doUpdateSet({
            parent_message_id: link.parentMessageId,
            origin_branch_id: link.originBranchId,
          }),
        )
        .execute();
    }
  });
}

/**
 * Clears the previous queue and declares a new restore.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param input - Source revision and expected record count. 원본 리비전과 예상 레코드 수입니다.
 */
async function beginRestoreQueue(
  db: Kysely<PostgresDatabase>,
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
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom(RECORDS_TABLE).execute();
    await trx
      .insertInto(QUEUE_TABLE)
      .values({
        source_revision: input.sourceRevision,
        total_records: input.recordCount,
        appended_records: 0,
        declared_at: new Date(),
      })
      .onConflict((oc) =>
        oc.column("singleton").doUpdateSet({
          source_revision: input.sourceRevision,
          total_records: input.recordCount,
          appended_records: 0,
          declared_at: new Date(),
        }),
      )
      .execute();
  });
}

/**
 * Appends self-describing records to the queue.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param records - Records to stage. 스테이징할 레코드입니다.
 */
async function appendRestoreRecords(
  db: Kysely<PostgresDatabase>,
  records: readonly RestoreRecord[],
): Promise<void> {
  if (records.length === 0) return;
  const payloads = records.map((record) =>
    JSON.stringify(encodeJsonValue(record)),
  );
  await db.transaction().execute(async (trx) => {
    for (let i = 0; i < payloads.length; i += RESTORE_APPLY_BATCH_RECORDS) {
      const chunk = payloads.slice(i, i + RESTORE_APPLY_BATCH_RECORDS);
      await trx
        .insertInto(RECORDS_TABLE)
        .values(chunk.map((payload) => ({ payload })))
        .execute();
    }
    await trx
      .updateTable(QUEUE_TABLE)
      .set((eb) => ({
        appended_records: sql<string>`${eb.ref("appended_records")} + ${records.length}`,
      }))
      .where("singleton", "=", true)
      .execute();
  });
}

/**
 * Applies every staged record through the ordinary domain write path.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param storage - Storage the staged records are applied through. 스테이징된 레코드를 적용할 저장소입니다.
 * @param staging - Staging port read by the apply loop. 적용 루프가 읽는 스테이징 포트입니다.
 * @param onProgress - Optional progress reporter. 선택적 진행률 보고 함수입니다.
 * @returns Applied count and the resulting revision. 적용된 개수와 결과 리비전입니다.
 */
async function applyRestoreQueue(
  db: Kysely<PostgresDatabase>,
  storage: () => ISqlStorage,
  staging: RestoreStagingPort,
  onProgress?: (progress: RestoreApplyProgress) => void,
): Promise<RestoreApplyResult> {
  const state = await readQueueState(db);
  if (!state) {
    throw new StoragePayloadError("No restore was declared");
  }
  return await applyRestoreRecords(storage(), staging, {
    onProgress,
    batchRecords: RESTORE_APPLY_BATCH_RECORDS,
    sourceRevision: state.sourceRevision,
  });
}

/** Discards the remaining queue without applying it. 남은 큐를 적용 없이 버립니다. */
async function abortRestoreQueue(db: Kysely<PostgresDatabase>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom(RECORDS_TABLE).execute();
    await trx
      .updateTable(QUEUE_TABLE)
      .set({
        declared_at: null,
        total_records: 0,
        appended_records: 0,
        source_revision: 0,
      })
      .where("singleton", "=", true)
      .execute();
  });
}

/**
 * Creates the PostgreSQL restore queue operations.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들입니다.
 * @param storage - Storage the staged records are applied through. 스테이징된 레코드를 적용할 저장소입니다.
 * @returns The `restore` namespace of the driver. 드라이버의 `restore` 네임스페이스입니다.
 */
export function createPostgresRestore(
  db: Kysely<PostgresDatabase>,
  storage: () => ISqlStorage,
) {
  const staging: RestoreStagingPort = {
    readBatch: (afterSequence, limit) =>
      readRestoreBatch(db, afterSequence, limit),
    remaining: () => restoreRemainingCount(db),
    replaceBranchGraphs: (input) => replaceRestoreBranchGraphs(db, input),
    upsertMessageBranchLinks: (links) =>
      upsertRestoreMessageBranchLinks(db, links),
    clearAll: async () => {
      await db.deleteFrom(RECORDS_TABLE).execute();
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
      await beginRestoreQueue(db, input);
    },

    /**
     * Appends self-describing records to the queue.
     *
     * @param records - Records to stage. 스테이징할 레코드입니다.
     */
    append: async (records: readonly RestoreRecord[]): Promise<void> => {
      await appendRestoreRecords(db, records);
    },

    /**
     * Applies every staged record through the ordinary domain write path.
     *
     * @param options - Optional progress reporter. 선택적 진행률 보고 함수입니다.
     * @returns Applied count and the resulting revision. 적용된 개수와 결과 리비전입니다.
     */
    apply: async (options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }): Promise<RestoreApplyResult> =>
      applyRestoreQueue(db, storage, staging, options?.onProgress),

    /** Discards the remaining queue without applying it. 남은 큐를 적용 없이 버립니다. */
    abort: async (): Promise<void> => {
      await abortRestoreQueue(db);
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