"use strict";

import { sql, type Kysely, type Transaction } from "kysely";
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
import { decodeJsonValue, encodeJsonValue } from "../../postgres/jsonCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { chunkIds, safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import type { SqliteWriteBatchController } from "../kysely/sqlHelpers.ts";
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
 * 저장된 페이로드를 복원 레코드로 파싱한다.
 *
 * @param value - Decoded payload. 디코딩된 페이로드.
 * @returns Parsed record, or `null` when the shape does not match. 파싱된 레코드, 형태 불일치 시 `null`.
 */
function parseRestoreRecord(value: unknown): RestoreRecord | null {
  const parsed = restoreRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Queue state read back with the remaining record count. 남은 레코드 수와 함께 읽은 큐 상태. */
type QueueState = {
  sourceRevision: number;
  total: number;
  appended: number;
  remaining: number;
};

/**
 * Reads the declared queue state.
 * 선언된 큐 상태를 읽는다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @returns Queue state, or `null` when no restore was declared. 큐 상태, 선언된 복원이 없으면 `null`.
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
 * `afterSequence`보다 큰 시퀀스의 다음 스테이징 배치를 읽는다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param afterSequence - Cursor sequence number. 시작 커서 시퀀스 번호.
 * @param limit - Maximum records to read. 읽을 최대 레코드 수.
 * @returns Batch with its last sequence, or `null` when empty. 마지막 시퀀스를 포함한 배치, 비었으면 `null`.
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

/** Counts remaining staged records. 남은 스테이징 레코드 수를 센다. */
async function restoreRemainingCount(
  db: Kysely<PostgresDatabase>,
): Promise<number> {
  const row = await db
    .selectFrom(RECORDS_TABLE)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirst();
  return Number(row?.count ?? 0);
}

/** Branch graph input of a restore apply step. 복원 적용 단계의 브랜치 그래프 입력. */
type RestoreBranchGraphInput = {
  chatIds: readonly string[];
  branches: readonly RestoreBranchRow[];
  activeBranches: readonly { chatId: string; branchId: string }[];
};

/**
 * Deletes existing branch-graph rows for the specified chats inside a transaction.
 * 트랜잭션 안에서 지정된 채팅의 기존 브랜치 그래프 행을 삭제한다.
 *
 * @param trx - Active SQLite transaction. 활성 SQLite 트랜잭션.
 * @param chatIds - Chat IDs whose branch graphs will be replaced. 브랜치 그래프를 교체할 채팅 ID 목록.
 */
async function deleteRestoreBranchGraphRows(
  trx: Transaction<PostgresDatabase>,
  chatIds: readonly string[],
): Promise<void> {
  for (const chunk of chunkIds(chatIds, "sqlite")) {
    await trx
      .deleteFrom("chat.active_branches")
      .where("chat_id", "in", chunk)
      .execute();
    await trx
      .deleteFrom("chat.message_branch_links")
      .where("chat_id", "in", chunk)
      .execute();
    await trx
      .deleteFrom("chat.branches")
      .where("chat_id", "in", chunk)
      .execute();
  }
}

/**
 * Upserts branch metadata rows for a restore step inside a transaction.
 * 트랜잭션 안에서 복원 단계의 브랜치 메타데이터 행을 업서트한다.
 *
 * @param trx - Active SQLite transaction. 활성 SQLite 트랜잭션.
 * @param branches - Branch rows to upsert. 업서트할 브랜치 행 목록.
 */
async function upsertRestoreBranchRows(
  trx: Transaction<PostgresDatabase>,
  branches: readonly RestoreBranchRow[],
): Promise<void> {
  const branchBatch = safeInsertBatchRows("sqlite", 7);
  for (let i = 0; i < branches.length; i += branchBatch) {
    const chunk = branches.slice(i, i + branchBatch);
    await trx
      .insertInto("chat.branches")
      .values(
        chunk.map((branch) => ({
          chat_id: branch.chatId,
          id: branch.id,
          parent_branch_id: branch.parentBranchId,
          fork_message_id: branch.forkMessageId,
          head_message_id: branch.headMessageId,
          reason: branch.reason,
          created_at: String(branch.createdAt),
        })),
      )
      .onConflict((oc) =>
        oc.columns(["chat_id", "id"]).doUpdateSet((eb) => ({
          parent_branch_id: eb.ref("excluded.parent_branch_id"),
          fork_message_id: eb.ref("excluded.fork_message_id"),
          head_message_id: eb.ref("excluded.head_message_id"),
          reason: eb.ref("excluded.reason"),
          created_at: eb.ref("excluded.created_at"),
        })),
      )
      .execute();
  }
}

/**
 * Upserts active branch pointers for a restore step inside a transaction.
 * 트랜잭션 안에서 복원 단계의 활성 브랜치 포인터를 업서트한다.
 *
 * @param trx - Active SQLite transaction. 활성 SQLite 트랜잭션.
 * @param activeBranches - Active branch pointers to upsert. 업서트할 활성 브랜치 포인터 목록.
 */
async function upsertRestoreActiveBranchRows(
  trx: Transaction<PostgresDatabase>,
  activeBranches: readonly { chatId: string; branchId: string }[],
): Promise<void> {
  const activeBatch = safeInsertBatchRows("sqlite", 2);
  for (let i = 0; i < activeBranches.length; i += activeBatch) {
    const chunk = activeBranches.slice(i, i + activeBatch);
    await trx
      .insertInto("chat.active_branches")
      .values(
        chunk.map((active) => ({
          chat_id: active.chatId,
          branch_id: active.branchId,
        })),
      )
      .onConflict((oc) =>
        oc.column("chat_id").doUpdateSet((eb) => ({
          branch_id: eb.ref("excluded.branch_id"),
        })),
      )
      .execute();
  }
}

/** Replaces branch graphs of affected chats. 영향받은 채팅의 브랜치 그래프를 교체한다. */
async function replaceRestoreBranchGraphs(
  db: Kysely<PostgresDatabase>,
  input: RestoreBranchGraphInput,
  batchController?: SqliteWriteBatchController,
): Promise<void> {
  if (input.chatIds.length === 0) return;
  const chatIds = [...input.chatIds];
  const run = async () => {
    await db.transaction().execute(async (trx) => {
      await deleteRestoreBranchGraphRows(trx, chatIds);
      await upsertRestoreBranchRows(trx, input.branches);
      await upsertRestoreActiveBranchRows(trx, input.activeBranches);
    });
  };
  await (batchController ? batchController.withBatchedWrites(run) : run());
}

/** Upserts message-to-branch links for a restore apply step. 복원 적용 단계의 메시지-브랜치 링크를 업서트한다. */
async function upsertRestoreMessageBranchLinks(
  db: Kysely<PostgresDatabase>,
  links: readonly RestoreMessageBranchLink[],
  batchController?: SqliteWriteBatchController,
): Promise<void> {
  if (links.length === 0) return;
  const run = async () => {
    await db.transaction().execute(async (trx) => {
      const batchSize = safeInsertBatchRows("sqlite", 4);
      for (let i = 0; i < links.length; i += batchSize) {
        const chunk = links.slice(i, i + batchSize);
        await trx
          .insertInto("chat.message_branch_links")
          .values(
            chunk.map((link) => ({
              chat_id: link.chatId,
              message_id: link.messageId,
              parent_message_id: link.parentMessageId,
              origin_branch_id: link.originBranchId,
            })),
          )
          .onConflict((oc) =>
            oc.columns(["chat_id", "message_id"]).doUpdateSet((eb) => ({
              parent_message_id: eb.ref("excluded.parent_message_id"),
              origin_branch_id: eb.ref("excluded.origin_branch_id"),
            })),
          )
          .execute();
      }
    });
  };
  await (batchController ? batchController.withBatchedWrites(run) : run());
}

/**
 * Clears the previous queue and declares a new restore.
 * 이전 큐를 비우고 새 복원을 선언한다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param input - Source revision and expected record count. 원본 리비전과 예상 레코드 수.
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
 * 자기 서술형 레코드를 큐에 추가한다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param records - Records to stage. 스테이징할 레코드.
 */
async function appendRestoreRecords(
  db: Kysely<PostgresDatabase>,
  records: readonly RestoreRecord[],
  batchController?: SqliteWriteBatchController,
): Promise<void> {
  if (records.length === 0) return;
  const payloads = records.map((record) =>
    JSON.stringify(encodeJsonValue(record)),
  );
  const batchSize = Math.min(
    RESTORE_APPLY_BATCH_RECORDS,
    safeInsertBatchRows("sqlite", 1),
  );
  const run = async () => {
    await db.transaction().execute(async (trx) => {
      for (let i = 0; i < payloads.length; i += batchSize) {
        const chunk = payloads.slice(i, i + batchSize);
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
  };
  await (batchController ? batchController.withBatchedWrites(run) : run());
}

/**
 * Applies every staged record through the ordinary domain write path.
 * 스테이징된 모든 레코드를 일반 도메인 쓰기 경로로 적용한다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param storage - Storage the staged records are applied through. 스테이징된 레코드를 적용할 저장소.
 * @param staging - Staging port read by the apply loop. 적용 루프가 읽는 스테이징 포트.
 * @param options - Optional progress reporter and SQLite write batch controller. 선택적 진행률 보고 함수 및 SQLite 쓰기 배치 컨트롤러.
 * @returns Applied count and resulting revision. 적용된 개수와 결과 리비전.
 */
async function applyRestoreQueue(
  db: Kysely<PostgresDatabase>,
  storage: () => ISqlStorage,
  staging: RestoreStagingPort,
  options?: {
    onProgress?: (progress: RestoreApplyProgress) => void;
    batchController?: SqliteWriteBatchController;
  },
): Promise<RestoreApplyResult> {
  const state = await readQueueState(db);
  if (!state) {
    throw new StoragePayloadError("No restore was declared");
  }
  const run = () =>
    applyRestoreRecords(storage(), staging, {
      onProgress: options?.onProgress,
      batchRecords: RESTORE_APPLY_BATCH_RECORDS,
      sourceRevision: state.sourceRevision,
    });
  return await (options?.batchController
    ? options.batchController.withBatchedWrites(run)
    : run());
}

/** Discards the remaining queue without applying it. 남은 큐를 적용 없이 버린다. */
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
 * PostgreSQL 복원 큐 작업을 생성한다.
 *
 * @param db - Kysely database handle. Kysely 데이터베이스 핸들.
 * @param storage - Storage the staged records are applied through. 스테이징된 레코드를 적용할 저장소.
 * @returns The `restore` namespace of the driver. 드라이버의 `restore` 네임스페이스.
 */
export function createPostgresRestore(
  db: Kysely<PostgresDatabase>,
  storage: () => ISqlStorage,
  batchController?: SqliteWriteBatchController,
) {
  const staging: RestoreStagingPort = {
    readBatch: (afterSequence, limit) =>
      readRestoreBatch(db, afterSequence, limit),
    remaining: () => restoreRemainingCount(db),
    replaceBranchGraphs: (input) =>
      replaceRestoreBranchGraphs(db, input, batchController),
    upsertMessageBranchLinks: (links) =>
      upsertRestoreMessageBranchLinks(db, links, batchController),
    clearAll: async () => {
      await db.deleteFrom(RECORDS_TABLE).execute();
    },
  };

  return {
    /**
     * Clears the previous queue and declares a new restore.
     * 이전 큐를 비우고 새 복원을 선언한다.
     *
     * @param input - Source revision and expected record count. 원본 리비전과 예상 레코드 수.
     */
    begin: async (input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> => {
      await beginRestoreQueue(db, input);
    },

    /**
     * Appends self-describing records to the queue.
     * 자기 서술형 레코드를 큐에 추가한다.
     *
     * @param records - Records to stage. 스테이징할 레코드.
     */
    append: async (records: readonly RestoreRecord[]): Promise<void> => {
      await appendRestoreRecords(db, records, batchController);
    },

    /**
     * Applies every staged record through the ordinary domain write path.
     * 스테이징된 모든 레코드를 일반 도메인 쓰기 경로로 적용한다.
     *
     * @param options - Optional progress reporter. 선택적 진행률 보고 함수.
     * @returns Applied count and resulting revision. 적용된 개수와 결과 리비전.
     */
    apply: async (options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }): Promise<RestoreApplyResult> =>
      applyRestoreQueue(db, storage, staging, {
        onProgress: options?.onProgress,
        batchController,
      }),

    /** Discards the remaining queue without applying it. 남은 큐를 적용 없이 버린다. */
    abort: async (): Promise<void> => {
      await abortRestoreQueue(db);
    },

    /**
     * Reads the queue state.
     * 큐 상태를 읽는다.
     *
     * @returns Queue state, or `null` when no restore was declared. 큐 상태, 선언된 복원이 없으면 `null`.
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

/**
 * Alias matching the SQLite storage namespace naming convention.
 * SQLite 스토리지 네임스페이스 명명 규칙에 맞춘 별칭.
 */
export const createSqliteRestore = createPostgresRestore;