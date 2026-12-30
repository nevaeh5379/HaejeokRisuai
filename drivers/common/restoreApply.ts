"use strict";

import type {
  ISqlStorage,
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
  SqlChatBranchReason,
} from "../../shared/storage/src/sqlStorage.ts";
import type { RestoreBatchPlan } from "./restoreRecords.ts";
import { z } from "zod";
import { planRestoreBatch } from "./restoreRecords.ts";
import { StoragePayloadError } from "./storageErrors.ts";

/** One branch row restored into `chat_branches` / `chat.branches`. 복원 시 분기 테이블에 기록할 행. */
export interface RestoreBranchRow {
  chatId: string;
  id: string;
  parentBranchId: string | null;
  forkMessageId: string | null;
  headMessageId: string | null;
  reason: SqlChatBranchReason;
  createdAt: number;
}

/** One message-to-branch link restored into `message_branch_links`. 복원 시 메시지 분기 링크 테이블에 기록할 행. */
export interface RestoreMessageBranchLink {
  chatId: string;
  messageId: string;
  parentMessageId: string | null;
  originBranchId: string;
}

/** One batch read from the staging queue. 스테이징 큐에서 읽은 배치. */
export interface RestoreStagingBatch {
  /** Records of this batch in staging order. 스테이징 순서의 배치 레코드. */
  readonly records: readonly RestoreRecord[];
  /** Highest sequence number in this batch. 이 배치의 마지막 시퀀스 번호. */
  readonly lastSequence: number;
}

/**
 * Staging queue access required by the restore apply loop.
 * 복원 적용 루프가 백엔드에 요구하는 스테이징 큐 접근 인터페이스.
 */
export interface RestoreStagingPort {
  /**
   * Reads the next batch of staged records strictly after `afterSequence`.
   * `afterSequence`보다 큰 시퀀스의 다음 스테이징 배치를 읽는다.
   *
   * @param afterSequence - Cursor sequence number (0 to start). 시작 커서 시퀀스 번호(처음은 0).
   * @param limit - Maximum records to read. 읽을 최대 레코드 수.
   * @returns Next batch, or `null` when exhausted. 다음 배치, 남은 레코드가 없으면 `null`.
   */
  readBatch(
    afterSequence: number,
    limit: number,
  ): Promise<RestoreStagingBatch | null>;

  /** Number of records still waiting to be applied. 적용 대기 중인 레코드 수. */
  remaining(): Promise<number>;

  /**
   * Replaces placeholder branch graphs for the given chats with restored branches and active pointers.
   * 지정한 채팅의 임시 분기 그래프를 복원된 분기와 활성 분기 포인터로 교체한다.
   */
  replaceBranchGraphs(input: {
    chatIds: readonly string[];
    branches: readonly RestoreBranchRow[];
    activeBranches: readonly { chatId: string; branchId: string }[];
  }): Promise<void>;

  /**
   * Upserts restored message branch links in bounded batches.
   * 복원된 메시지 분기 링크를 배치 단위로 upsert한다.
   */
  upsertMessageBranchLinks(
    links: readonly RestoreMessageBranchLink[],
  ): Promise<void>;

  /**
   * Removes all staged records after restore succeeds.
   * 복원이 완료된 뒤 스테이징된 레코드를 모두 제거한다.
   */
  clearAll(): Promise<void>;
}

interface RestoreRunState {
  applied: number;
  clearDatabase: boolean;
  authorNotesCleared: boolean;
  allowScriptWrite: boolean;
  revision: number;
  afterSequence: number;
}

function hasEntityWrites(plan: RestoreBatchPlan): boolean {
  const { commit } = plan;
  return (
    commit.characters.length > 0 ||
    commit.chats.length > 0 ||
    commit.messages.length > 0
  );
}

function hasCollectionWrites(plan: RestoreBatchPlan): boolean {
  const { commit } = plan;
  return (
    commit.root.upserts.length > 0 ||
    commit.root.deletes.length > 0 ||
    commit.presets !== undefined ||
    commit.modules !== undefined ||
    commit.plugins !== undefined ||
    commit.pluginStorage !== undefined ||
    (commit.authorNotes?.length ?? 0) > 0
  );
}

function hasPlanWrites(plan: RestoreBatchPlan, clearDatabase: boolean): boolean {
  return hasEntityWrites(plan) || hasCollectionWrites(plan) || clearDatabase;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function collectMessageBranchLinks(
  records: readonly RestoreRecord[],
  explicitBranchChats: ReadonlySet<string>,
): RestoreMessageBranchLink[] {
  const links: RestoreMessageBranchLink[] = [];
  for (const record of records) {
    if (record.type !== "message") continue;
    const originBranchId = nonEmptyString(record.originBranchId);
    if (!explicitBranchChats.has(record.chatId) || !originBranchId) continue;
    links.push({
      chatId: record.chatId,
      messageId: record.id,
      parentMessageId: nonEmptyString(record.parentMessageId),
      originBranchId,
    });
  }
  return links;
}

function addBranchPlans(
  plan: RestoreBatchPlan,
  branches: RestoreBranchRow[],
  explicitBranchChats: Set<string>,
  activeBranches: Map<string, string>,
): void {
  for (const branch of plan.branches.create) {
    const row = toRestoreBranchRow(branch.chatId, branch.data);
    explicitBranchChats.add(row.chatId);
    branches.push(row);
  }
  for (const active of plan.branches.activate) {
    explicitBranchChats.add(active.chatId);
    activeBranches.set(active.chatId, active.branchId);
  }
}

async function restoreBranchGraphs(
  staging: RestoreStagingPort,
  explicitBranchChats: Set<string>,
  branches: RestoreBranchRow[],
  activeBranches: Map<string, string>,
): Promise<void> {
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
      const root = list.find((branch) => branch.reason === "root") ?? list[0];
      activeBranches.set(chatId, root.id);
    }
  }

  await staging.replaceBranchGraphs({
    chatIds: [...explicitBranchChats],
    branches,
    activeBranches: [...activeBranches.entries()].map(([chatId, branchId]) => ({
      chatId,
      branchId,
    })),
  });
}

async function streamMessageBranchLinks(
  staging: RestoreStagingPort,
  explicitBranchChats: ReadonlySet<string>,
  batchRecords: number,
): Promise<void> {
  let afterSequence = 0;
  for (;;) {
    const batch = await staging.readBatch(afterSequence, batchRecords);
    if (!batch) break;
    afterSequence = batch.lastSequence;
    const links = collectMessageBranchLinks(
      batch.records,
      explicitBranchChats,
    );
    if (links.length > 0) await staging.upsertMessageBranchLinks(links);
  }
}

interface RestoreRunOptions {
  onProgress?: (progress: RestoreApplyProgress) => void;
  batchRecords?: number;
  sourceRevision: number;
}

interface RestoreRunLoop {
  storage: ISqlStorage;
  staging: RestoreStagingPort;
  options: RestoreRunOptions;
  state: RestoreRunState;
  batchRecords: number;
  total: number;
  branches: RestoreBranchRow[];
  explicitBranchChats: Set<string>;
  activeBranches: Map<string, string>;
}

async function applyBatch(loop: RestoreRunLoop, batch: {
  records: readonly RestoreRecord[];
  lastSequence: number;
}): Promise<void> {
  const { state, options, storage } = loop;
  state.afterSequence = batch.lastSequence;
  const plan = planRestoreBatch(batch.records, {
    baseRevision: state.revision,
    clearDatabase: state.clearDatabase,
    sourceRevision: options.sourceRevision,
    authorNotesAlreadyCleared: state.authorNotesCleared,
    allowScriptWrite: state.allowScriptWrite,
  });
  state.allowScriptWrite = plan.allowScriptWrite;
  if (hasPlanWrites(plan, state.clearDatabase)) {
    const result = await storage.commit(plan.commit);
    state.revision = result.revision;
    if ((plan.commit.authorNotes?.length ?? 0) > 0) {
      state.authorNotesCleared = true;
    }
  }
  addBranchPlans(
    plan,
    loop.branches,
    loop.explicitBranchChats,
    loop.activeBranches,
  );
  for (const entry of plan.coldStorage) {
    await storage.coldStorage.set(entry.key, entry.value);
  }
  state.applied += batch.records.length;
  state.clearDatabase = false;
  options.onProgress?.({
    phase: "applying",
    applied: state.applied,
    total: loop.total,
  });
}

async function runRestoreBatches(loop: RestoreRunLoop): Promise<void> {
  for (;;) {
    const batch = await loop.staging.readBatch(
      loop.state.afterSequence,
      loop.batchRecords,
    );
    if (!batch) break;
    await applyBatch(loop, batch);
  }
}

/**
 * Applies staged restore records through `commit()` and `coldStorage.set()`.
 * Pass 1 streams batches (clearing the previous database on the first batch).
 * Pass 2 restores explicit branch graphs and message branch links after all chats and messages exist.
 * 스테이징된 복원 레코드를 `commit()`과 `coldStorage.set()`으로 적용한다.
 * 1패스에서는 첫 배치에서 기존 데이터베이스를 비우며 스트리밍 적용하고, 2패스에서는 모든 채팅과 메시지가 커밋된 뒤 명시적 분기 그래프와 메시지 분기 링크를 복원한다.
 */
export async function applyRestoreRecords(
  storage: ISqlStorage,
  staging: RestoreStagingPort,
  options: RestoreRunOptions,
): Promise<RestoreApplyResult> {
  const batchRecords = options.batchRecords ?? 500;
  const total = await staging.remaining();
  const state: RestoreRunState = {
    applied: 0,
    clearDatabase: true,
    authorNotesCleared: false,
    allowScriptWrite: false,
    revision: storage.getRevision(),
    afterSequence: 0,
  };
  options.onProgress?.({ phase: "applying", applied: 0, total });
  if (total === 0) {
    options.onProgress?.({ phase: "committing", applied: 0, total: 0 });
    return { revision: state.revision, applied: 0, total: 0 };
  }

  const loop: RestoreRunLoop = {
    storage,
    staging,
    options,
    state,
    batchRecords,
    total,
    branches: [],
    explicitBranchChats: new Set<string>(),
    activeBranches: new Map<string, string>(),
  };
  await runRestoreBatches(loop);

  if (loop.explicitBranchChats.size > 0) {
    await restoreBranchGraphs(
      staging,
      loop.explicitBranchChats,
      loop.branches,
      loop.activeBranches,
    );
    await streamMessageBranchLinks(staging, loop.explicitBranchChats, batchRecords);
  }

  await staging.clearAll();
  options.onProgress?.({
    phase: "committing",
    applied: state.applied,
    total,
  });
  return {
    revision: storage.getRevision(),
    applied: state.applied,
    total,
  };
}

const restoreBranchDataSchema = z.strictObject({
  id: z.string().min(1),
  chatId: z.string().optional(),
  reason: z.enum(["root", "manual", "reroll"]),
  parentBranchId: z.string().nullish(),
  forkMessageId: z.string().nullish(),
  headMessageId: z.string().nullish(),
  createdAt: z.number().finite().optional(),
});

/**
 * Converts a staged branch record into a persisted branch row.
 * 스테이징된 분기 레코드를 저장 가능한 분기 행으로 변환한다.
 */
function toRestoreBranchRow(chatId: string, data: unknown): RestoreBranchRow {
  const parsed = restoreBranchDataSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue.path[0] === "id") {
      throw new StoragePayloadError("restore branch data needs a string id");
    }
    if (issue.path[0] === "reason") {
      throw new StoragePayloadError(
        "restore branch data needs a root, manual, or reroll reason",
      );
    }
    throw new StoragePayloadError("restore branch data must be an object");
  }

  const record = parsed.data;
  return {
    chatId,
    id: record.id,
    parentBranchId: nonEmptyString(record.parentBranchId),
    forkMessageId: nonEmptyString(record.forkMessageId),
    headMessageId: nonEmptyString(record.headMessageId),
    reason: record.reason,
    createdAt: record.createdAt === undefined ? 0 : Math.trunc(record.createdAt),
  };
}
