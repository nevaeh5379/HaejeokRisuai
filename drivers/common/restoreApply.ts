"use strict";

import type {
  ISqlStorage,
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
  SqlChatBranchReason,
} from "../../shared/storage/src/sqlStorage.ts";
import type { JsonObject } from "../../shared/protocol/json.ts";
import { planRestoreBatch } from "./restoreRecords.ts";
import { StoragePayloadError } from "./storageErrors.ts";

/** One branch row restored into `chat_branches` / `chat.branches`. 복원 시 분기 테이블에 기록할 행 하나입니다. */
export interface RestoreBranchRow {
  chatId: string;
  id: string;
  parentBranchId: string | null;
  forkMessageId: string | null;
  headMessageId: string | null;
  reason: SqlChatBranchReason;
  createdAt: number;
}

/** One message-to-branch link restored into `message_branch_links`. 복원 시 메시지 분기 링크 테이블에 기록할 행 하나입니다. */
export interface RestoreMessageBranchLink {
  chatId: string;
  messageId: string;
  parentMessageId: string | null;
  originBranchId: string;
}

/** One batch read from the staging queue. 스테이징 큐에서 읽은 배치 하나입니다. */
export interface RestoreStagingBatch {
  /** Records of this batch in staging order. 스테이징 순서대로의 이 배치 레코드입니다. */
  readonly records: readonly RestoreRecord[];
  /** Highest sequence number in this batch. 이 배치의 마지막 시퀀스 번호입니다. */
  readonly lastSequence: number;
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
   * Reads the next batch of staged records strictly after `afterSequence`.
   * `afterSequence`보다 큰 시퀀스의 다음 스테이징 배치를 읽습니다.
   *
   * @param afterSequence - Cursor sequence number (0 to start). 시작 커서 시퀀스 번호입니다(처음은 0).
   * @param limit - Maximum records to read. 읽을 최대 레코드 수입니다.
   * @returns The next batch, or null when no more records remain. 다음 배치이거나, 남은 레코드가 없으면 null입니다.
   */
  readBatch(
    afterSequence: number,
    limit: number,
  ): Promise<RestoreStagingBatch | null>;

  /** Records still waiting to be applied. 아직 적용되지 않은 레코드 수입니다. */
  remaining(): Promise<number>;

  /**
   * Replaces placeholder branch graphs for the given chats with exact restored
   * branches and active branch pointers.
   * 지정한 채팅의 임시 분기 그래프를 복원된 실제 분기와 활성 분기 포인터로 교체합니다.
   *
   * @param input - Chat IDs, branch rows, and active branch pointers. 채팅 ID, 분기 행, 활성 분기 포인터입니다.
   */
  replaceBranchGraphs(input: {
    chatIds: readonly string[];
    branches: readonly RestoreBranchRow[];
    activeBranches: readonly { chatId: string; branchId: string }[];
  }): Promise<void>;

  /**
   * Upserts restored message branch links in bounded batches.
   * 복원된 메시지 분기 링크를 제한된 배치 단위로 upsert합니다.
   *
   * @param links - Message branch links to write. 기록할 메시지 분기 링크입니다.
   */
  upsertMessageBranchLinks(
    links: readonly RestoreMessageBranchLink[],
  ): Promise<void>;

  /**
   * Removes all staged records after every restore pass has succeeded.
   * 모든 복원 패스가 성공한 뒤 스테이징된 레코드를 모두 제거합니다.
   */
  clearAll(): Promise<void>;
}

/**
 * Applies staged restore records through the ordinary domain write path.
 *
 * Pass 1 streams batches through `commit()` and `coldStorage.set()`, clearing
 * the previous database on the first batch. Pass 2 (when the backup carries
 * explicit branch metadata) runs after all chats and messages exist so branch
 * foreign keys and message branch links are restored without ordering or memory
 * issues.
 * 스테이징된 복원 레코드를 일반 도메인 쓰기 경로로 적용합니다. 1패스에서는 첫 배치에서
 * 이전 데이터베이스를 비우며 `commit()`과 `coldStorage.set()`으로 스트리밍 적용합니다.
 * 2패스(백업에 명시적 분기 메타데이터가 있을 때)는 모든 채팅과 메시지가 커밋된 뒤 실행되어
 * 외래 키 순서 문제나 메모리 급증 없이 분기 그래프와 메시지 분기 링크를 복원합니다.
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

  if (total === 0) {
    options.onProgress?.({ phase: "committing", applied: 0, total: 0 });
    return { revision, applied: 0, total: 0 };
  }

  const explicitBranchChats = new Set<string>();
  const branches: RestoreBranchRow[] = [];
  const activeBranches = new Map<string, string>();
  let afterSequence = 0;

  for (;;) {
    const batch = await staging.readBatch(afterSequence, batchRecords);
    if (!batch) break;
    afterSequence = batch.lastSequence;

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
      (plan.commit.authorNotes !== undefined &&
        plan.commit.authorNotes.length > 0) ||
      clearDatabase;

    if (hasWrites) {
      const result = await storage.commit(plan.commit);
      revision = result.revision;
      if (plan.commit.authorNotes && plan.commit.authorNotes.length > 0) {
        authorNotesCleared = true;
      }
    }

    for (const branch of plan.branches.create) {
      const row = toRestoreBranchRow(branch.chatId, branch.data);
      explicitBranchChats.add(row.chatId);
      branches.push(row);
    }
    for (const active of plan.branches.activate) {
      explicitBranchChats.add(active.chatId);
      activeBranches.set(active.chatId, active.branchId);
    }
    for (const entry of plan.coldStorage) {
      await storage.coldStorage.set(entry.key, entry.value);
    }

    applied += batch.records.length;
    clearDatabase = false;
    options.onProgress?.({ phase: "applying", applied, total });
  }

  if (explicitBranchChats.size > 0) {
    // Ensure every chat with explicit branches has an active branch pointer.
    // 명시적 분기가 있는 모든 채팅에 활성 분기 포인터가 존재하도록 보장합니다.
    const branchesByChat = new Map<string, RestoreBranchRow[]>();
    for (const branch of branches) {
      let list = branchesByChat.get(branch.chatId);
      if (!list) {
        list = [];
        branchesByChat.set(branch.chatId, list);
      }
      list.push(branch);
    }
    for (const [chatId, list] of branchesByChat) {
      if (!activeBranches.has(chatId) && list.length > 0) {
        const root = list.find((b) => b.reason === "root") ?? list[0];
        activeBranches.set(chatId, root.id);
      }
    }

    await staging.replaceBranchGraphs({
      chatIds: [...explicitBranchChats],
      branches,
      activeBranches: [...activeBranches.entries()].map(
        ([chatId, branchId]) => ({ chatId, branchId }),
      ),
    });

    // Pass 2: stream message branch links in bounded batches now that all
    // chats, messages, and branches exist in storage.
    // 2패스: 모든 채팅·메시지·분기가 저장된 상태에서 메시지 분기 링크를 제한된 배치로 스트리밍합니다.
    let linkAfterSequence = 0;
    for (;;) {
      const batch = await staging.readBatch(linkAfterSequence, batchRecords);
      if (!batch) break;
      linkAfterSequence = batch.lastSequence;

      const links: RestoreMessageBranchLink[] = [];
      for (const record of batch.records) {
        if (
          record.type === "message" &&
          explicitBranchChats.has(record.chatId) &&
          typeof record.originBranchId === "string" &&
          record.originBranchId.length > 0
        ) {
          links.push({
            chatId: record.chatId,
            messageId: record.id,
            parentMessageId:
              typeof record.parentMessageId === "string" &&
              record.parentMessageId.length > 0
                ? record.parentMessageId
                : null,
            originBranchId: record.originBranchId,
          });
        }
      }
      if (links.length > 0) {
        await staging.upsertMessageBranchLinks(links);
      }
    }
  }

  await staging.clearAll();
  options.onProgress?.({ phase: "committing", applied, total });
  return { revision: storage.getRevision(), applied, total };
}

/**
 * Converts one staged branch record into a persisted branch row.
 *
 * Accepts `"root"`, `"manual"`, and `"reroll"` reasons and preserves
 * `parentBranchId`, `forkMessageId`, `headMessageId`, and `createdAt`.
 * 스테이징된 분기 레코드를 저장 가능한 분기 행으로 변환합니다. `"root"`, `"manual"`,
 * `"reroll"` 사유를 모두 허용하며 `parentBranchId`, `forkMessageId`,
 * `headMessageId`, `createdAt`을 보존합니다.
 *
 * @param chatId - Chat the branch belongs to. 분기가 속한 채팅입니다.
 * @param data - Branch document from the backup. 백업의 분기 문서입니다.
 * @returns Normalized branch row. 정규화된 분기 행입니다.
 */
function toRestoreBranchRow(chatId: string, data: unknown): RestoreBranchRow {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new StoragePayloadError("restore branch data must be an object");
  }

  const record = data as JsonObject;
  const id = record.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new StoragePayloadError("restore branch data needs a string id");
  }

  const rawReason = record.reason;
  if (rawReason !== "root" && rawReason !== "manual" && rawReason !== "reroll") {
    throw new StoragePayloadError(
      "restore branch data needs a root, manual, or reroll reason",
    );
  }

  const createdAt =
    typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
      ? Math.trunc(record.createdAt)
      : 0;

  return {
    chatId,
    id,
    parentBranchId:
      typeof record.parentBranchId === "string" &&
      record.parentBranchId.length > 0
        ? record.parentBranchId
        : null,
    forkMessageId:
      typeof record.forkMessageId === "string" &&
      record.forkMessageId.length > 0
        ? record.forkMessageId
        : null,
    headMessageId:
      typeof record.headMessageId === "string" &&
      record.headMessageId.length > 0
        ? record.headMessageId
        : null,
    reason: rawReason,
    createdAt,
  };
}
