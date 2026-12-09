"use strict";

import type {
  ISqlStorage,
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
} from "../../shared/storage/src/sqlStorage.ts";
import type { SqlCreateChatBranchInput } from "../../shared/storage/src/sqlStorage.ts";
import { planRestoreBatch } from "./restoreRecords.ts";
import { StoragePayloadError } from "./storageErrors.ts";

/** One batch read from the staging queue. 스테이징 큐에서 읽은 배치 하나입니다. */
export interface RestoreStagingBatch {
  /** Records of this batch in staging order. 스테이징 순서대로의 이 배치 레코드입니다. */
  readonly records: readonly RestoreRecord[];
  /**
   * Removes this batch. Called only after every write of the batch succeeded.
   * 이 배치를 제거합니다. 배치의 모든 쓰기가 성공한 뒤에만 호출됩니다.
   */
  drop(): Promise<void>;
}

/**
 * Queue access the apply loop needs from a backend.
 *
 * Keeping this tiny means a driver implements storage only, and the whole apply
 * sequence exists once for every backend.
 * 적용 루프가 백엔드에 요구하는 큐 접근입니다. 이 표면을 작게 유지하면 드라이버는
 * 저장만 구현하고, 적용 순서는 모든 백엔드에 대해 한 번만 존재합니다.
 */
export interface RestoreStagingPort {
  /**
   * Reads the oldest staged records without removing them.
   * 가장 오래된 스테이징 레코드를 제거하지 않고 읽습니다.
   *
   * @param limit - Maximum records to read. 읽을 최대 레코드 수입니다.
   * @returns The next batch, or null when the queue is empty. 다음 배치이거나, 큐가 비면 null입니다.
   */
  nextBatch(limit: number): Promise<RestoreStagingBatch | null>;

  /** Records still waiting to be applied. 아직 적용되지 않은 레코드 수입니다. */
  remaining(): Promise<number>;
}

/**
 * Applies staged restore records through the ordinary domain write path.
 *
 * The first batch clears the previous database so a restore replaces instead of
 * merging. Branch graphs are created after the commit that inserts their chat,
 * because a branch row refers to its chat.
 * 스테이징된 복원 레코드를 일반 도메인 쓰기 경로로 적용합니다. 첫 배치가 이전
 * 데이터베이스를 비우므로 복원은 병합이 아니라 교체입니다. 분기 행이 채팅을
 * 참조하므로 분기 그래프는 해당 채팅을 삽입한 커밋 뒤에 만듭니다.
 *
 * @param storage - Storage backend the records are written through. 레코드를 기록할 저장소 백엔드입니다.
 * @param staging - Queue the records are read from. 레코드를 읽을 큐입니다.
 * @param options - Batch size and progress reporter. 배치 크기와 진행률 보고 함수입니다.
 * @returns Applied count and the resulting revision. 적용된 개수와 결과 리비전입니다.
 */
export async function applyRestoreRecords(
  storage: ISqlStorage,
  staging: RestoreStagingPort,
  options: {
    onProgress?: (progress: RestoreApplyProgress) => void;
    batchRecords?: number;
    sourceRevision: number;
  },
): Promise<RestoreApplyResult> {
  const batchRecords = options.batchRecords ?? 500;
  const total = await staging.remaining();
  let applied = 0;
  let clearDatabase = true;
  let authorNotesCleared = false;
  let allowScriptWrite = false;
  let revision = storage.getRevision();

  options.onProgress?.({ phase: "applying", applied, total });

  for (;;) {
    const batch = await staging.nextBatch(batchRecords);
    if (!batch) break;

    const plan = planRestoreBatch(batch.records, {
      baseRevision: revision,
      clearDatabase,
      sourceRevision: options.sourceRevision,
      authorNotesAlreadyCleared: authorNotesCleared,
      allowScriptWrite,
    });
    allowScriptWrite = plan.allowScriptWrite;

    const hasWrites =
      plan.commit.characters.length > 0 ||
      plan.commit.chats.length > 0 ||
      plan.commit.messages.length > 0 ||
      plan.commit.root.upserts.length > 0 ||
      plan.commit.root.deletes.length > 0 ||
      plan.commit.presets !== undefined ||
      plan.commit.modules !== undefined ||
      plan.commit.plugins !== undefined ||
      plan.commit.pluginStorage !== undefined ||
      plan.authorNotes !== null ||
      clearDatabase;

    if (hasWrites) {
      const result = await storage.commit(plan.commit);
      revision = result.revision;
      if (plan.authorNotes) authorNotesCleared = true;
    }

    for (const branch of plan.branches.create) {
      const input = toBranchInput(branch.chatId, branch.data);
      await storage.branch.create(input);
    }
    for (const active of plan.branches.activate) {
      await storage.branch.activate(active.chatId, active.branchId);
    }
    for (const entry of plan.coldStorage) {
      await storage.coldStorage.set(entry.key, entry.value);
    }

    await batch.drop();
    applied += batch.records.length;
    clearDatabase = false;
    options.onProgress?.({ phase: "applying", applied, total });
  }

  options.onProgress?.({ phase: "committing", applied, total });
  return { revision: storage.getRevision(), applied, total };
}

/**
 * Converts one staged branch record into the create input.
 *
 * The record stores the branch document as opaque JSON, so the ids and the
 * reason are read once here instead of in every driver.
 * 스테이징된 분기 레코드를 생성 입력으로 변환합니다. 레코드는 분기 문서를 불투명한
 * JSON으로 담으므로, id와 사유를 드라이버마다가 아니라 여기서 한 번만 읽습니다.
 *
 * @param chatId - Chat the branch belongs to. 분기가 속한 채팅입니다.
 * @param data - Branch document from the backup. 백업의 분기 문서입니다.
 * @returns Branch create input. 분기 생성 입력입니다.
 */
function toBranchInput(
  chatId: string,
  data: unknown,
): SqlCreateChatBranchInput {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new StoragePayloadError("restore branch data must be an object");
  }

  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) record[key] = value;
  const id = record.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new StoragePayloadError("restore branch data needs a string id");
  }

  const rawReason = record.reason;
  if (rawReason !== "manual" && rawReason !== "reroll") {
    throw new StoragePayloadError(
      "restore branch data needs a manual or reroll reason",
    );
  }

  const createdAt =
    typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
      ? record.createdAt
      : 0;

  const input: SqlCreateChatBranchInput = {
    id,
    chatId,
    reason: rawReason,
    createdAt,
  };
  if (typeof record.parentBranchId === "string") {
    input.parentBranchId = record.parentBranchId;
  }
  if (typeof record.forkMessageId === "string") {
    input.forkMessageId = record.forkMessageId;
  }
  return input;
}
