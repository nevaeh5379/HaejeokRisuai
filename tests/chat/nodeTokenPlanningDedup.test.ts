import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { createChatGenerationPlan } from "@risuai/chat-core/generation.ts";
import {
  normalizeChatContinuationRequest,
  normalizeChatPlanRequest,
} from "@risuai/protocol/chatExecutor.ts";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import { createNodeChatExecutor } from "../../backend/runtimes/node/executors/chatExecutor.ts";
import { countTokensBatch } from "../../backend/runtimes/node/util/tokenizeCount.ts";

vi.mock("src/ts/core/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("src/ts/core/platform")>();
  return {
    ...actual,
    isNodeServer: true,
  };
});

import { forageStorage } from "src/ts/core/globalApi.svelte";
import { NodeStorage } from "src/ts/storage/files/nodeStorage";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { SessionTokenCountCache } from "src/ts/tokenizer/sessionTokenCountCache";
import { ChatTokenizer } from "src/ts/tokenizer/tokenizer";
import { tryCreateNodeChatGenerationPlan } from "src/ts/process/chat/nodePlanner";

interface SqliteHarness {
  storage: SqliteStorage;
  cleanup: () => Promise<void>;
}

interface NodeSpyHarness {
  nodeStorage: NodeStorage;
  serverExecutor: ReturnType<typeof createNodeChatExecutor>;
  tokenizeCalls: string[][];
  getRemotePlanCalls: () => number;
}

/**
 * Opens a temporary real SQLite storage wired to `getSqlStorage` with a plugin
 * provider preset active and `useTokenizerCaching` disabled (default).
 * 임시 실제 SQLite 저장소를 열어 `getSqlStorage`에 연결하고, 플러그인 프로바이더
 * 프리셋과 기본값(`useTokenizerCaching: false`)을 준비함.
 *
 * @returns Initialized SQLite storage and cleanup callback.
 * 초기화된 SQLite 저장소와 정리 콜백.
 */
async function openTokenizerSqliteHarness(): Promise<SqliteHarness> {
  const dir = mkdtempSync(join(tmpdir(), "risuai-token-plan-"));
  const executor = createNodeSqliteExecutor(join(dir, "db.sqlite"));
  const storage = new SqliteStorage(executor);
  await storage.init();
  const preset = await storage.preset.create("Plugin Provider Preset");
  await storage.preset.active.set(preset.id);
  await storage.preset.update(preset.id, {
    aiModel: "custom",
    currentPluginProvider: "test-plugin-provider",
    maxResponse: 512,
  });
  await storage.setting.set("useTokenizerCaching", false);
  await storage.setting.set("gptVisionQuality", "low");
  setSqlStorageForTesting(storage);

  return {
    storage,
    cleanup: async () => {
      setSqlStorageForTesting(null);
      await storage.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Installs a `NodeStorage` backed by real server token-counting and planning
 * handlers while recording call counts.
 * 실제 서버 토큰 계산 및 계획 핸들러에 연결된 `NodeStorage`를 설치하고 호출 횟수를 기록함.
 *
 * @param generationId - Generation ID returned by the server planner. 서버 계획기가 반환할 생성 ID.
 * @returns Spy harness bound to `forageStorage.realStorage`. `forageStorage.realStorage`에 연결된 스파이 하네스.
 */
function attachNodePlannerSpy(generationId: string): NodeSpyHarness {
  const nodeStorage = new NodeStorage();
  const serverExecutor = createNodeChatExecutor({
    countTokensBatch,
    createGenerationId: () => generationId,
  });
  const tokenizeCalls: string[][] = [];
  let remotePlanCalls = 0;

  vi.spyOn(nodeStorage, "tokenizeCountBatch").mockImplementation(
    async (texts, encoding) => {
      tokenizeCalls.push([...texts]);
      return countTokensBatch(texts, encoding);
    },
  );
  vi.spyOn(nodeStorage, "planChatGeneration").mockImplementation(
    async (request) => {
      remotePlanCalls += 1;
      return serverExecutor.planGeneration(request);
    },
  );
  forageStorage.realStorage = nodeStorage;

  return {
    nodeStorage,
    serverExecutor,
    tokenizeCalls,
    getRemotePlanCalls: () => remotePlanCalls,
  };
}

/**
 * Compares a locally computed generation plan against the Node server planner
 * on the exact same formatted prompt and accounting options.
 * 동일한 포맷 프롬프트와 토큰 계산 설정으로 로컬 생성 계획과 노드 서버 계획의
 * 일치를 검증함.
 */
async function assertServerPlanParity(
  spy: NodeSpyHarness,
  tokenizer: ChatTokenizer,
  formated: OpenAIChat[],
  localPlan: Awaited<ReturnType<typeof createChatGenerationPlan>>,
): Promise<void> {
  const accounting = await tokenizer.getTokenAccountingOptions(false);
  const serverPlan = await spy.serverExecutor.planGeneration({
    formated,
    maxContextTokens: 4096,
    maxResponseTokens: 256,
    chatAdditionalTokens: accounting.chatAdditionalTokens,
    encoding: "cl100k_base",
    useName: accounting.useName,
    countThoughts: accounting.countThoughts,
    supportsInlayImage: accounting.supportsInlayImage,
    visionQuality: accounting.visionQuality,
    model: "custom",
  });
  expect(localPlan.ok).toBe(true);
  expect(serverPlan.ok).toBe(true);
  if (localPlan.ok && serverPlan.ok) {
    expect(localPlan.inputTokens).toBe(serverPlan.inputTokens);
    expect(localPlan.outputTokens).toBe(serverPlan.outputTokens);
    expect(localPlan.keptIndexes).toEqual(serverPlan.keptIndexes);
  }
}

/**
 * Verifies warmed `ChatTokenizer` session reuse across stages and exact parity
 * between local cached planning and server planning.
 * 단계 간 `ChatTokenizer` 세션 캐시 재사용과 로컬 캐시 계획·서버 계획 간의
 * 완전한 일치를 검증함.
 */
async function verifyWarmedSessionPlanning(): Promise<void> {
  const spy = attachNodePlannerSpy("server-gen-id");
  const tokenizer = new ChatTokenizer(3, "name");
  expect(await tokenizer.tokenizeChats([])).toBe(0);
  expect(await tokenizer.tokenizeChatsDetailed([])).toEqual([]);
  expect(spy.tokenizeCalls).toHaveLength(0);

  const historyMessages: OpenAIChat[] = [
    { role: "system", content: "You are an aristocratic narrator." },
    { role: "user", content: "Good evening, tell me a short tale." },
    {
      role: "assistant",
      content: "The lantern glowed softly across the marble courtyard.",
    },
  ];
  const stage1Total = await tokenizer.tokenizeChats(historyMessages);
  expect(stage1Total).toBeGreaterThan(0);
  expect(spy.tokenizeCalls).toHaveLength(1);

  const detailedCounts = await tokenizer.tokenizeChatsDetailed(historyMessages);
  expect(detailedCounts.reduce((acc, value) => acc + value, 0)).toBe(stage1Total);
  expect(spy.tokenizeCalls).toHaveLength(1);

  const formated: OpenAIChat[] = [
    ...historyMessages,
    { role: "system", content: "Keep the reply concise." },
  ];
  const runtime = {
    tokenizeChatsDetailed: (chats: OpenAIChat[]) =>
      tokenizer.tokenizeChatsDetailed(chats),
    getGenerationSettings: () => ({ maxResponseTokens: 256 }),
    createGenerationId: () => "local-gen-id",
    getGenerationModel: () => "custom",
    requestModel: async () => ({ model: "custom" }),
  };

  expect(
    await tryCreateNodeChatGenerationPlan({
      formated,
      maxContextTokens: 4096,
      tokenizer,
      runtime,
    }),
  ).toBeNull();
  expect(spy.getRemotePlanCalls()).toBe(0);

  const localPlan = await createChatGenerationPlan(runtime, {
    formated,
    maxContextTokens: 4096,
  });
  expect(spy.tokenizeCalls).toHaveLength(2);
  expect(spy.tokenizeCalls[1]).toEqual(["Keep the reply concise."]);

  await assertServerPlanParity(spy, tokenizer, formated, localPlan);
}

/**
 * Verifies cold `ChatTokenizer` instances still use the remote server planner.
 * 캐시가 비어 있는 `ChatTokenizer`는 기존 원격 서버 계획 경로를 유지하는지 검증함.
 */
async function verifyColdRemotePlanning(): Promise<void> {
  const spy = attachNodePlannerSpy("cold-server-gen-id");
  const coldTokenizer = new ChatTokenizer(3, "name");
  const formated: OpenAIChat[] = [
    { role: "user", content: "Fresh uncached prompt." },
  ];
  const plan = await tryCreateNodeChatGenerationPlan({
    formated,
    maxContextTokens: 4096,
    tokenizer: coldTokenizer,
    runtime: {
      getGenerationSettings: () => ({ maxResponseTokens: 256 }),
      getGenerationModel: () => "custom",
    },
  });
  expect(spy.getRemotePlanCalls()).toBe(1);
  expect(plan?.ok).toBe(true);
  if (plan?.ok) {
    expect(plan.generationId).toBe("cold-server-gen-id");
    expect(plan.keptIndexes).toEqual([0]);
  }
}

/**
 * Verifies overlapping concurrent `SessionTokenCountCache.countTexts` calls
 * share in-flight promises and never duplicate uncached loads.
 * 동시에 겹치는 `SessionTokenCountCache.countTexts` 호출이 진행 중인 프로미스를
 * 공유하며 미캐시 로딩을 중복 실행하지 않는지 검증함.
 */
async function verifyConcurrentCacheDedup(): Promise<void> {
  const cache = new SessionTokenCountCache();
  const batches: string[][] = [];
  const gates: Array<() => void> = [];

  const loader = (uniqueTexts: string[]): Promise<number[]> => {
    batches.push([...uniqueTexts]);
    return new Promise((resolve) => {
      gates.push(() => resolve(uniqueTexts.map((text) => text.length)));
    });
  };

  const firstCall = cache.countTexts(["alpha", "beta", "alpha"], loader);
  const secondCall = cache.countTexts(["beta", "gamma", "beta"], loader);

  expect(batches).toEqual([["alpha", "beta"], ["gamma"]]);
  for (const release of gates) {
    release();
  }

  expect(await Promise.all([firstCall, secondCall])).toEqual([
    [5, 4, 5],
    [4, 5, 4],
  ]);
  expect(await cache.countTexts(["alpha", "beta", "gamma"], loader)).toEqual([
    5, 4, 5,
  ]);
  expect(batches).toHaveLength(2);
}

/**
 * Verifies `ChatTokenizer` clears memoized loader promises on rejection so
 * subsequent retries recover cleanly.
 * `ChatTokenizer`의 메모이제이션 로더가 실패 시 프로미스를 초기화하여 이후
 * 재시도가 정상 복구되는지 검증함.
 */
async function verifyTokenizerLoaderRecovery(): Promise<void> {
  attachNodePlannerSpy("retry-gen-id");
  const sql = await getSqlStorage();
  const tokenizer = new ChatTokenizer(3, "name");

  const originalSettingGet = sql.setting.get.bind(sql.setting);
  let accountingFailedOnce = false;
  vi.spyOn(sql.setting, "get").mockImplementation(async (key) => {
    if (key === "gptVisionQuality" && !accountingFailedOnce) {
      accountingFailedOnce = true;
      throw new Error("transient setting read failure");
    }
    return originalSettingGet(key);
  });

  await expect(tokenizer.getTokenAccountingOptions(false)).rejects.toThrow(
    "transient setting read failure",
  );
  const accounting = await tokenizer.getTokenAccountingOptions(false);
  expect(accounting.visionQuality).toBe("low");

  const originalPresetActiveGet = sql.preset.active.get.bind(sql.preset.active);
  let contextFailedOnce = false;
  vi.spyOn(sql.preset.active, "get").mockImplementation(async () => {
    if (!contextFailedOnce) {
      contextFailedOnce = true;
      throw new Error("transient preset read failure");
    }
    return originalPresetActiveGet();
  });

  await expect(
    tokenizer.tokenizeChats([{ role: "user", content: "Retry prompt" }]),
  ).rejects.toThrow("transient preset read failure");
  expect(
    await tokenizer.tokenizeChats([{ role: "user", content: "Retry prompt" }]),
  ).toBeGreaterThan(0);
}

describe("SessionTokenCountCache", () => {
  test("deduplicates repeated strings within a batch and across subsequent calls", async () => {
    const cache = new SessionTokenCountCache();
    const batches: string[][] = [];
    const loader = async (uniqueTexts: string[]): Promise<number[]> => {
      batches.push([...uniqueTexts]);
      return uniqueTexts.map((text) => text.length);
    };

    expect(await cache.countTexts(["alpha", "", "beta", "alpha"], loader)).toEqual([
      5, 0, 4, 5,
    ]);
    expect(batches).toEqual([["alpha", "beta"]]);

    expect(await cache.countTexts(["beta", "alpha", "gamma"], loader)).toEqual([
      4, 5, 5,
    ]);
    expect(batches).toEqual([["alpha", "beta"], ["gamma"]]);

    expect(await cache.countTexts(["alpha", "beta", "gamma"], loader)).toEqual([
      5, 4, 5,
    ]);
    expect(batches).toHaveLength(2);
  });

  test("reports cache overlap accurately for cold, empty, and warmed texts", async () => {
    const cache = new SessionTokenCountCache();
    expect(cache.hasCachedOverlap([])).toBe(true);
    expect(cache.hasCachedOverlap(["", ""])).toBe(true);
    expect(cache.hasCachedOverlap(["unseen"])).toBe(false);

    await cache.countTexts(["cached line"], async () => [3]);
    expect(cache.hasCachedOverlap(["other", "cached line"])).toBe(true);
    expect(cache.hasCachedOverlap(["other", "another"])).toBe(false);
  });

  test("deduplicates overlapping texts across concurrent in-flight loads", async () => {
    await verifyConcurrentCacheDedup();
  });

  test("clears in-flight state on rejection so subsequent calls retry cleanly", async () => {
    const cache = new SessionTokenCountCache();
    let attempt = 0;
    const loader = async (uniqueTexts: string[]): Promise<number[]> => {
      attempt += 1;
      if (attempt === 1) throw new Error("transient tokenize failure");
      return uniqueTexts.map((text) => text.length);
    };

    await expect(cache.countTexts(["retry-me"], loader)).rejects.toThrow(
      "transient tokenize failure",
    );
    expect(await cache.countTexts(["retry-me"], loader)).toEqual([8]);
    expect(attempt).toBe(2);
  });
});

describe("chatExecutor request schema", () => {
  test("accepts explicit false flags on plan and continuation requests", () => {
    const plan = normalizeChatPlanRequest({
      formated: [{ role: "user", content: "Hello" }],
      maxContextTokens: 4096,
      maxResponseTokens: 256,
      chatAdditionalTokens: 3,
      encoding: "cl100k_base",
      useName: false,
      countThoughts: false,
      supportsInlayImage: false,
    });
    expect(plan.error).toBeUndefined();
    expect(plan.value?.countThoughts).toBe(false);

    const cont = normalizeChatContinuationRequest({
      result: "Finished.",
      encoding: "cl100k_base",
      usedContinueTokens: 0,
      minimumTokens: 10,
      continueIncomplete: false,
    });
    expect(cont.error).toBeUndefined();
    expect(cont.value?.continueIncomplete).toBe(false);
  });
});

describe("Node chat token planning deduplication", () => {
  const originalRealStorage = forageStorage.realStorage;

  afterEach(() => {
    forageStorage.realStorage = originalRealStorage;
    vi.restoreAllMocks();
  });

  test("reuses session token counts across stages and skips redundant /api/chat-executor/plan upload", async () => {
    const harness = await openTokenizerSqliteHarness();
    try {
      await verifyWarmedSessionPlanning();
    } finally {
      await harness.cleanup();
    }
  });

  test("preserves remote /api/chat-executor/plan path when tokenizer has no cached overlap", async () => {
    const harness = await openTokenizerSqliteHarness();
    try {
      await verifyColdRemotePlanning();
    } finally {
      await harness.cleanup();
    }
  });

  test("recovers from transient rejections in ChatTokenizer memoized loaders", async () => {
    const harness = await openTokenizerSqliteHarness();
    try {
      await verifyTokenizerLoaderRecovery();
    } finally {
      await harness.cleanup();
    }
  });
});
