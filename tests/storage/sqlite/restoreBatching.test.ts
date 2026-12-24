// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import type {
  ISqliteExecutor,
  SqliteBatchStatement,
} from "../../../drivers/sqlite/adapters/executor.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";
import {
  Fragment,
  Manifest,
  MAX_FRAGMENT_RECORDS,
  type BackupRecord,
} from "../../../shared/backup/src/stream/databaseBackup.ts";
import {
  createSqlPortableDatabaseStreamRestoreSession,
  type PortableDatabaseStreamRestoreProgress,
} from "../../../frontend/ts/storage/backup/portableDatabaseStreamRestore.ts";

/**
 * Call counters captured from a real SQLite executor wrapper.
 * 실제 SQLite 실행기 래퍼에서 수집한 호출 횟수.
 */
interface ExecutorCounters {
  queryCalls: number;
  executeCalls: number;
  executeBatchCalls: number;
}

/**
 * Wraps a real `node:sqlite` executor to expose `executeBatch` and count RPC calls.
 * 실제 `node:sqlite` 실행기를 감싸 `executeBatch`를 제공하고 호출 횟수를 집계한다.
 *
 * @param inner - Real SQLite executor instance. 실제 SQLite 실행기 인스턴스.
 * @param counters - Mutable counter record. 가변 카운터 객체.
 * @returns Wrapped executor sharing the same database connection. 동일 DB 연결을 공유하는 래퍼 실행기.
 */
function wrapCountingExecutor(
  inner: ISqliteExecutor,
  counters: ExecutorCounters,
): ISqliteExecutor {
  return {
    query(sql, params) {
      counters.queryCalls += 1;
      return inner.query(sql, params);
    },
    execute(sql, params) {
      counters.executeCalls += 1;
      return inner.execute(sql, params);
    },
    async executeBatch(statements: readonly SqliteBatchStatement[]) {
      counters.executeBatchCalls += 1;
      for (const statement of statements) {
        await inner.execute(statement.sql, statement.params);
      }
    },
    execBatch(sql) {
      return inner.execBatch(sql);
    },
    transaction(fn) {
      return inner.transaction((tx) => fn(wrapCountingExecutor(tx, counters)));
    },
    close() {
      return inner.close();
    },
  };
}

/**
 * Builds message records for one linear chat with ascending timestamps.
 * 증가하는 타임스탬프를 가진 단일 선형 채팅용 메시지 레코드 목록을 생성한다.
 *
 * @param chatId - Owning chat ID. 소유 채팅 ID.
 * @param count - Number of messages to emit. 생성할 메시지 수.
 * @param baseTime - Base epoch millisecond timestamp. 기준 에포크 밀리초 타임스탬프.
 * @returns Message backup records. 메시지 백업 레코드 목록.
 */
function buildLinearMessages(
  chatId: string,
  count: number,
  baseTime: number,
): BackupRecord[] {
  const records: BackupRecord[] = [];
  for (let i = 0; i < count; i++) {
    const id = `${chatId}-m-${i}`;
    records.push({
      type: "message",
      chatId,
      id,
      position: i,
      ...(i > 0 ? { parentMessageId: `${chatId}-m-${i - 1}` } : {}),
      originBranchId: `${chatId}-root`,
      data: {
        role: i % 2 === 0 ? "user" : "char",
        data: `Message ${i}`,
        chatId: id,
        time: baseTime + i * 1000,
      },
    });
  }
  return records;
}

/**
 * Builds branch and active-branch records for the branched test chat.
 * 분기 테스트 채팅용 브랜치 및 활성 브랜치 레코드를 생성한다.
 *
 * @param branchedChatId - Branched chat identifier. 분기 채팅 식별자.
 * @returns Branch graph backup records. 브랜치 그래프 백업 레코드 목록.
 */
function buildBranchRecords(branchedChatId: string): BackupRecord[] {
  return [
    {
      type: "branch",
      chatId: branchedChatId,
      data: {
        id: `${branchedChatId}-root`,
        parentBranchId: null,
        forkMessageId: null,
        headMessageId: `${branchedChatId}-m-98`,
        reason: "root",
        createdAt: 0,
      },
    },
    {
      type: "branch",
      chatId: branchedChatId,
      data: {
        id: `${branchedChatId}-alt`,
        parentBranchId: `${branchedChatId}-root`,
        forkMessageId: `${branchedChatId}-m-49`,
        headMessageId: `${branchedChatId}-m-99`,
        reason: "manual",
        createdAt: 1,
      },
    },
    {
      type: "active-branch",
      chatId: branchedChatId,
      branchId: `${branchedChatId}-alt`,
    },
  ];
}

/**
 * Builds a 250-message backup dataset spanning one linear chat and one branched chat.
 * 선형 채팅 1개와 분기 채팅 1개에 걸친 250개 메시지 백업 데이터를 생성한다.
 *
 * @returns Ordered backup records and expected chat IDs. 정렬된 백업 레코드와 기대 채팅 ID 목록.
 */
function buildRestoreRecords(): {
  records: BackupRecord[];
  charId: string;
  linearChatId: string;
  branchedChatId: string;
} {
  const charId = "char-batch-1";
  const linearChatId = "chat-linear";
  const branchedChatId = "chat-branched";
  const records: BackupRecord[] = [
    { type: "meta", formatVersion: 1, revision: 0 },
    {
      type: "character",
      position: 0,
      id: charId,
      data: { chaId: charId, type: "character", name: "Batch Tester" },
    },
    {
      type: "chat",
      characterId: charId,
      position: 0,
      id: linearChatId,
      data: { id: linearChatId, name: "Linear", note: "" },
    },
    {
      type: "chat",
      characterId: charId,
      position: 1,
      id: branchedChatId,
      data: { id: branchedChatId, name: "Branched", note: "" },
    },
    ...buildLinearMessages(linearChatId, 150, 1000),
    ...buildLinearMessages(branchedChatId, 99, 500_000),
    {
      type: "message",
      chatId: branchedChatId,
      id: `${branchedChatId}-m-99`,
      position: 99,
      parentMessageId: `${branchedChatId}-m-49`,
      originBranchId: `${branchedChatId}-alt`,
      data: {
        role: "char",
        data: "Alt branch message",
        chatId: `${branchedChatId}-m-99`,
        time: 500_000 + 99 * 1000,
      },
    },
    ...buildBranchRecords(branchedChatId),
  ];
  return { records, charId, linearChatId, branchedChatId };
}

/**
 * Counts record types to populate a matching streaming manifest.
 * 스트리밍 매니페스트 생성을 위해 레코드 타입별 개수를 집계한다.
 *
 * @param records - Ordered backup records. 정렬된 백업 레코드 목록.
 * @returns Record count map by type. 타입별 레코드 개수 맵.
 */
function countRecordTypes(
  records: readonly BackupRecord[],
): Partial<Record<BackupRecord["type"], number>> {
  const counts: Partial<Record<BackupRecord["type"], number>> = {};
  for (const record of records) {
    counts[record.type] = (counts[record.type] ?? 0) + 1;
  }
  return counts;
}

/**
 * Streams backup records through `createSqlPortableDatabaseStreamRestoreSession`.
 * `createSqlPortableDatabaseStreamRestoreSession`을 통해 백업 레코드를 스트리밍 복원한다.
 *
 * @param storage - Target real SQLite storage. 대상 실제 SQLite 저장소.
 * @param records - Ordered backup records. 정렬된 백업 레코드 목록.
 * @param counters - Executor counters reset right before streaming. 스트리밍 직전 초기화할 실행기 카운터.
 * @returns Captured restore progress events. 수집된 복원 진행률 이벤트 목록.
 */
async function streamDatasetIntoStorage(
  storage: SqliteStorage,
  records: readonly BackupRecord[],
  counters: ExecutorCounters,
): Promise<PortableDatabaseStreamRestoreProgress[]> {
  const events: PortableDatabaseStreamRestoreProgress[] = [];
  const session = await createSqlPortableDatabaseStreamRestoreSession(
    storage,
    (event) => events.push(event),
  );
  counters.queryCalls = 0;
  counters.executeCalls = 0;
  counters.executeBatchCalls = 0;

  let fragmentIndex = 1;
  for (
    let offset = 0;
    offset < records.length;
    offset += MAX_FRAGMENT_RECORDS
  ) {
    await session.writeFragment(
      Fragment.create(
        fragmentIndex,
        records.slice(offset, offset + MAX_FRAGMENT_RECORDS),
      ),
    );
    fragmentIndex += 1;
  }
  await session.finish(
    Manifest.create({
      revision: 0,
      totalFragments: fragmentIndex - 1,
      totalRecords: records.length,
      counts: countRecordTypes(records),
    }),
  );
  return events;
}

/**
 * Runs the 250-message real-SQLite batching verification scenario.
 * 실제 SQLite에서 250개 메시지 배치 복원 검증 시나리오를 실행한다.
 *
 * @param dir - Temporary directory hosting the SQLite file. SQLite 파일을 저장할 임시 디렉터리.
 */
async function runBatchRestoreScenario(dir: string): Promise<void> {
  const counters: ExecutorCounters = {
    queryCalls: 0,
    executeCalls: 0,
    executeBatchCalls: 0,
  };
  const executor = wrapCountingExecutor(
    createNodeSqliteExecutor(join(dir, "test.sqlite")),
    counters,
  );
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  try {
    const dataset = buildRestoreRecords();
    const events = await streamDatasetIntoStorage(
      storage,
      dataset.records,
      counters,
    );
    expect(counters.executeBatchCalls).toBeGreaterThan(0);
    expect(counters.queryCalls).toBeLessThan(50);

    const phases = new Set(events.map((event) => event.phase));
    expect(phases.has("staging")).toBe(true);
    expect(phases.has("applying")).toBe(true);
    expect(phases.has("committing")).toBe(true);
    expect(
      events.some(
        (event) =>
          event.phase === "applying" &&
          event.totalRecords === dataset.records.length,
      ),
    ).toBe(true);

    expect(await storage.message.list(dataset.linearChatId)).toHaveLength(150);
    // Active alt branch path: m-0..m-49 (50 messages) + alt m-99 (1 message).
    expect(await storage.message.list(dataset.branchedChatId)).toHaveLength(51);
    expect(await storage.branch.list(dataset.branchedChatId)).toHaveLength(2);
    const chats = await storage.chat.list(dataset.charId, {
      offset: 0,
      limit: 10,
    });
    const linearChat = chats.find((chat) => chat.id === dataset.linearChatId);
    expect(linearChat?.lastDate).toBe(1000 + 149 * 1000);
  } finally {
    await storage.close();
  }
}

describe("SQLite restore batching and streaming progress (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("batches 250 messages with minimal queries and emits progress phases", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-batch-restore-"));
    tempDirs.push(dir);
    await runBatchRestoreScenario(dir);
  });
});
