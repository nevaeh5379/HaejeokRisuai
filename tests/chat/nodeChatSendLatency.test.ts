import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import type { ISqliteExecutor } from "../../drivers/sqlite/adapters/executor.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import { NodeApiClient } from "@risuai/storage-remote/nodeApiClient";
import {
  ActiveStorageRuntime,
  installActiveStorageRuntime,
  resetActiveStorageRuntimeForTesting,
} from "src/ts/storage/runtime/activeStorageRuntime";
import { AutoStorage } from "src/ts/storage/files/autoStorage";
import {
  beginNodeGenerationLifecycle,
  endNodeGenerationLifecycle,
} from "src/ts/process/realtime/nodeGenerationLifecycle";
import {
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { pluginV2 } from "src/ts/plugins/plugins.svelte";
import { customV3ProviderMetaStore } from "src/ts/plugins/apiV3/providerStore";
import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer } from "src/ts/model/types";
import { requestChatData } from "src/ts/process/request/chatRequestOrchestrator";

vi.mock("src/ts/storage/files/nodeStorage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("src/ts/storage/files/nodeStorage")>();
  return {
    ...actual,
    getNodeServerProxyAuth: vi.fn(async () => "test-auth"),
  };
});

interface TracedDb {
  dir: string;
  storage: SqliteStorage;
  sqls: string[];
}

const lifecyclePayloadSchema = z.object({
  state: z.string(),
});

/**
 * Wraps a real SQLite executor to record SQL statements for query-count assertions.
 * 쿼리 수 검증을 위해 실제 SQLite 실행기를 감싸 SQL 문을 기록함.
 *
 * @param inner - Underlying real SQLite executor. 실제 SQLite 실행기.
 * @param sqls - Mutable SQL trace list. 가변 SQL 기록 배열.
 * @returns Wrapped executor sharing the same database connection. 동일 DB 연결을 공유하는 래퍼 실행기.
 */
function wrapExecutor(inner: ISqliteExecutor, sqls: string[]): ISqliteExecutor {
  return {
    query(sql, params) {
      sqls.push(sql);
      return inner.query(sql, params);
    },
    execute(sql, params) {
      sqls.push(sql);
      return inner.execute(sql, params);
    },
    execBatch(sql) {
      sqls.push(sql);
      return inner.execBatch(sql);
    },
    transaction(fn) {
      return inner.transaction((tx) => fn(wrapExecutor(tx, sqls)));
    },
    close: () => inner.close(),
  };
}

/**
 * Opens a temporary real SQLite storage with SQL query tracing enabled.
 * SQL 쿼리 추적이 켜진 임시 실제 SQLite 저장소를 엶.
 *
 * @returns Opened database handle and recorded SQL array. 열린 DB 핸들과 SQL 기록 배열.
 */
async function openTracedDb(): Promise<TracedDb> {
  const dir = mkdtempSync(join(tmpdir(), "risuai-send-latency-"));
  const sqls: string[] = [];
  const storage = new SqliteStorage(
    wrapExecutor(createNodeSqliteExecutor(join(dir, "test.sqlite")), sqls),
    "node-sqlite",
  );
  await storage.init();
  setSqlStorageForTesting(storage);
  return { dir, storage, sqls };
}

/**
 * Closes a traced temporary database and clears global test state.
 * 추적용 임시 데이터베이스를 닫고 전역 테스트 상태를 정리함.
 *
 * @param db - Opened traced database. 열린 추적 데이터베이스.
 */
async function closeTracedDb(db: TracedDb): Promise<void> {
  clearActiveSelection();
  setSqlStorageForTesting(null);
  resetActiveStorageRuntimeForTesting();
  await db.storage.close();
  rmSync(db.dir, { recursive: true, force: true });
}

/**
 * Extracts the lifecycle state field from a serialized request body.
 * 직렬화된 요청 본문에서 생명주기 상태 필드를 추출함.
 *
 * @param body - Request body init value. 요청 본문 값.
 * @returns Lifecycle state string, or empty string when absent. 생명주기 상태 문자열.
 */
function readLifecycleState(body: BodyInit | null | undefined): string {
  if (typeof body !== "string") return "";
  const parsed = lifecyclePayloadSchema.safeParse(JSON.parse(body));
  return parsed.success ? parsed.data.state : "";
}

/**
 * Registers a temporary V3 provider model and returns its cleanup callback.
 * 임시 V3 프로바이더 모델을 등록하고 정리 콜백을 반환함.
 *
 * @param name - Provider name. 프로바이더 이름.
 * @returns Cleanup callback removing the registered provider. 등록된 프로바이더를 제거하는 정리 콜백.
 */
function registerTestProvider(name: string): () => void {
  const modelId = `pluginmodel:::${name}`;
  pluginV2.providers.set(name, async () => ({ success: true, content: "ok" }));
  customV3ProviderMetaStore.push({
    id: modelId,
    name,
    shortName: name,
    fullName: name,
    internalID: modelId,
    provider: LLMProvider.AsIs,
    format: LLMFormat.Plugin,
    flags: [LLMFlags.hasFullSystemPrompt],
    parameters: ["temperature"],
    tokenizer: LLMTokenizer.Unknown,
  });
  return () => {
    pluginV2.providers.delete(name);
    const idx = customV3ProviderMetaStore.findIndex((item) => item.id === modelId);
    if (idx >= 0) customV3ProviderMetaStore.splice(idx, 1);
  };
}

/**
 * Verifies non-blocking lifecycle start and ordered terminal delivery.
 * 논블로킹 생명주기 시작과 종료 이벤트 순서 보장을 검증함.
 */
async function verifyNonBlockingLifecycleOrder(): Promise<void> {
  const db = await openTracedDb();
  try {
    const states: string[] = [];
    let releaseStarted: (() => void) | null = null;
    const remoteProfile = {
      mode: "remote" as const,
      baseUrl: "http://127.0.0.1:6001",
      serverOrigin: "http://127.0.0.1:6001",
    };
    const apiClient = new NodeApiClient(remoteProfile, async (_input, init) => {
      const state = readLifecycleState(init?.body);
      states.push(state);
      if (state === "started") {
        await new Promise<void>((resolve) => {
          releaseStarted = resolve;
        });
      }
      return Response.json({ success: true });
    });
    installActiveStorageRuntime(
      new ActiveStorageRuntime({
        profile: remoteProfile,
        sql: db.storage,
        assets: new AutoStorage(),
        nodeApiClient: apiClient,
      }),
    );

    const lifecycleId = await beginNodeGenerationLifecycle("chat-1");
    expect(lifecycleId).toBeTruthy();
    expect(states).toEqual(["started"]);

    const endPromise = endNodeGenerationLifecycle("chat-1", lifecycleId, false);
    await Promise.resolve();
    expect(states).toEqual(["started"]);

    releaseStarted?.();
    await endPromise;
    expect(states).toEqual(["started", "finished"]);
  } finally {
    await closeTracedDb(db);
  }
}

/**
 * Verifies requestChatData skips full message reload when no request trigger exists.
 * `request` 트리거가 없을 때 `requestChatData`가 전체 메시지 재조회를 생략하는지 검증함.
 */
async function verifyNoTriggerSkipsMessageReload(): Promise<void> {
  const db = await openTracedDb();
  const cleanupProvider = registerTestProvider("fast-v3");
  try {
    const sql = await getSqlStorage();
    const preset = await sql.preset.create("V3 Preset");
    await sql.preset.update(preset.id, {
      aiModel: "pluginmodel:::fast-v3",
      subModel: "pluginmodel:::fast-v3",
    });
    await sql.preset.active.set(preset.id);

    const char = await sql.character.create("No Trigger Hero");
    const chat = await sql.chat.create(char.id, "Main Chat");
    await sql.message.save(chat.id, {
      chatId: "m-1",
      role: "user",
      data: "hello",
      position: 0,
    });
    selectCharacter(char.id, chat.id);

    db.sqls.length = 0;
    const response = await requestChatData(
      { formated: [{ role: "user", content: "hello" }], bias: {} },
      "model",
    );

    expect(response.type).toBe("success");
    const messageQueries = db.sqls.filter((query) =>
      /\bFROM\s+"?chat__messages"?\b/i.test(query),
    );
    expect(messageQueries).toHaveLength(0);
  } finally {
    cleanupProvider();
    await closeTracedDb(db);
  }
}

describe("chat send non-blocking lifecycle and trigger/plugin deduplication", () => {
  afterEach(() => {
    clearActiveSelection();
    setSqlStorageForTesting(null);
    resetActiveStorageRuntimeForTesting();
  });

  test(
    "beginNodeGenerationLifecycle resolves immediately while preserving started->finished order",
    verifyNonBlockingLifecycleOrder,
  );
  test(
    "skips message.list reload when no request trigger exists and executes V3 plugin provider cleanly",
    verifyNoTriggerSkipsMessageReload,
  );
});
