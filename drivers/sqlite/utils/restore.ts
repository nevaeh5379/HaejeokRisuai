"use strict";

import { sql, type Kysely } from "kysely";
import {
  applyRestoreRecords,
  type RestoreStagingBatch,
  type RestoreStagingPort,
} from "../../common/restoreApply.ts";
import { RESTORE_APPLY_BATCH_RECORDS } from "../../common/restoreRecordPlan.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { restoreRecordSchema } from "../../common/domainSchemas.ts";
import { decodeJsonValue, encodeJsonValue } from "../../postgres/jsonCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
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
  const records = rows.map(row => restoreRecordSchema.parse(decodeJsonValue(row.payload)));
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
  if (state.remaining < state.total) {
    throw new StoragePayloadError("The staged backup is incomplete");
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