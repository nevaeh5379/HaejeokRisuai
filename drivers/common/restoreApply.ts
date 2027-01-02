import type {
  ISqlStorage,
  RestoreApplyProgress,
  RestoreApplyResult,
} from "../../shared/storage/src/sqlStorage.ts";
import type { BranchGraphWrite, BranchLink } from "../../shared/protocol/domain/storageWrites.ts";
import type { RestoreRecord } from "../../shared/protocol/domain/restoreRecord.ts";
import { planRestoreBatch, writeRestoreBatch, RESTORE_APPLY_BATCH_RECORDS } from "./restoreRecordPlan.ts";

export interface RestoreStagingBatch {
  readonly records: readonly RestoreRecord[];
  readonly lastSequence: number;
}

export interface RestoreStagingPort {
  readBatch(afterSequence: number, limit: number): Promise<RestoreStagingBatch | null>;
  remaining(): Promise<number>;
  clearAll(): Promise<void>;
}

interface RestoreRunOptions {
  onProgress?: (progress: RestoreApplyProgress) => void;
  batchRecords?: number;
  sourceRevision: number;
}

/** Converts a staged message row into a branch link when its chat uses explicit branches. 명시적 분기를 사용하는 채팅의 스테이징 메시지 행을 분기 링크로 변환한다. */
function toBranchLink(
  row: RestoreRecord,
  chats: ReadonlySet<string>,
): BranchLink | null {
  if (row.type !== "message" || !chats.has(row.chatId) || !row.originBranchId) {
    return null;
  }
  const parentMessageId =
    row.parentMessageId && row.parentMessageId.length > 0
      ? row.parentMessageId
      : null;
  return {
    chatId: row.chatId,
    messageId: row.id,
    parentMessageId,
    originBranchId: row.originBranchId,
  };
}

/** Streams message ancestry after all branches exist. 모든 분기가 생성된 후 메시지 상위 관계를 스트리밍한다. */
async function writeLinks(
  storage: ISqlStorage,
  staging: RestoreStagingPort,
  chats: ReadonlySet<string>,
  limit: number,
): Promise<void> {
  let cursor = 0;
  for (;;) {
    const batch = await staging.readBatch(cursor, limit);
    if (!batch) return;
    cursor = batch.lastSequence;
    const links: BranchLink[] = [];
    for (const row of batch.records) {
      const link = toBranchLink(row, chats);
      if (link) links.push(link);
    }
    if (links.length) await storage.branch.upsertLinks(links);
  }
}

class RestoreGraph {
  private readonly branches: BranchGraphWrite["branches"] = [];
  private readonly roots = new Map<string, string>();
  private readonly active = new Map<string, string>();

  /** Retains only branch definitions and active IDs across batches. 배치 간에는 분기 정의와 활성 ID만 유지한다. */
  add(graph: BranchGraphWrite): void {
    for (const branch of graph.branches) {
      this.branches.push(branch);
      if (branch.reason === "root" || !this.roots.has(branch.chatId)) {
        this.roots.set(branch.chatId, branch.id);
      }
    }
    for (const row of graph.activeBranches) this.active.set(row.chatId, row.branchId);
  }

  /** Installs branch pointers before replaying message links. 메시지 연결을 적용하기 전에 분기 포인터를 설치한다. */
  async write(storage: ISqlStorage, staging: RestoreStagingPort, limit: number): Promise<void> {
    if (this.branches.length === 0 && this.active.size === 0) return;
    for (const [chatId, rootId] of this.roots) {
      if (!this.active.has(chatId)) this.active.set(chatId, rootId);
    }
    const activeBranches = Array.from(this.active, ([chatId, branchId]) => ({
      chatId,
      branchId,
    }));
    await storage.branch.replaceGraphs({
      branches: this.branches,
      activeBranches,
    });
    await writeLinks(storage, staging, new Set(this.active.keys()), limit);
  }
}

/** Applies staged records, retaining only branch metadata between batches. 배치 사이에는 분기 메타데이터만 유지하면서 스테이징된 레코드를 적용한다. */
export async function applyRestoreRecords(
  storage: ISqlStorage,
  staging: RestoreStagingPort,
  options: RestoreRunOptions,
): Promise<RestoreApplyResult> {
  const limit = options.batchRecords ?? RESTORE_APPLY_BATCH_RECORDS;
  const total = await staging.remaining();
  const graph = new RestoreGraph();
  let applied = 0;
  let cursor = 0;
  options.onProgress?.({ phase: "applying", applied, total });
  for (;;) {
    const batch = await staging.readBatch(cursor, limit);
    if (!batch) break;
    const plan = planRestoreBatch(batch.records, options.sourceRevision);
    if (cursor === 0) await storage.reset();
    await writeRestoreBatch(storage, plan);
    graph.add(plan.graph);
    cursor = batch.lastSequence;
    applied += batch.records.length;
    options.onProgress?.({ phase: "applying", applied, total });
  }
  await graph.write(storage, staging, limit);
  await staging.clearAll();
  options.onProgress?.({ phase: "committing", applied, total });
  return { revision: (await storage.getState()).revision, applied, total };
}
