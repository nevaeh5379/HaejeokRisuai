// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import type { ISqliteExecutor } from "../../drivers/sqlite/adapters/executor.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import type { JsonObject } from "../../shared/protocol/json.ts";

/**
 * Recorded query trace captured from an inspecting SQLite executor wrapper.
 * 검사형 SQLite 실행기 래퍼에서 수집한 쿼리 실행 기록.
 */
interface QueryTrace {
  sqls: string[];
  rawRows: JsonObject[][];
  jsonRemoveAttempts: number;
}

/**
 * Sentinel strings embedded in heavy module fields for projection checks.
 * 투영 검증을 위해 대용량 모듈 필드에 삽입하는 센티넬 문자열.
 */
interface ModuleSentinels {
  loreSentinel: string;
  regexSentinel: string;
  assetSentinel: string;
  cjsSentinel: string;
  bgSentinel: string;
  triggerSentinel: string;
  toggleSentinel: string;
}

/**
 * Wraps a real `node:sqlite` executor to record SQL queries and raw rows,
 * optionally simulating a SQLite build without `json_remove`.
 * 실제 `node:sqlite` 실행기를 감싸 SQL 쿼리와 원시 행을 기록하며, 선택적으로
 * `json_remove`가 없는 SQLite 빌드를 시뮬레이션한다.
 *
 * @param inner - Real SQLite executor. 실제 SQLite 실행기.
 * @param trace - Mutable query trace accumulator. 가변 쿼리 기록 누적 객체.
 * @param failJsonRemove - Whether queries using `json_remove` should throw. `json_remove` 포함 쿼리 실패 여부.
 * @returns Wrapped executor sharing the same database connection. 동일 DB 연결을 공유하는 래퍼 실행기.
 */
function wrapInspectingExecutor(
  inner: ISqliteExecutor,
  trace: QueryTrace,
  failJsonRemove = false,
): ISqliteExecutor {
  return {
    async query(sql, params) {
      trace.sqls.push(sql);
      if (sql.includes("json_remove")) {
        trace.jsonRemoveAttempts += 1;
        if (failJsonRemove) {
          throw new Error("no such function: json_remove");
        }
      }
      const rows = await inner.query(sql, params);
      trace.rawRows.push(rows);
      return rows;
    },
    execute: (sql, params) => inner.execute(sql, params),
    execBatch: (sql) => inner.execBatch(sql),
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn(wrapInspectingExecutor(tx, trace, failJsonRemove)),
      ),
    close: () => inner.close(),
  };
}

/**
 * Generates sentinel strings used across heavy module JSON properties.
 * 대용량 모듈 JSON 프로퍼티 전반에 사용할 센티넬 문자열을 생성한다.
 *
 * @returns Sentinel string map. 센티넬 문자열 맵.
 */
function createSentinels(): ModuleSentinels {
  return {
    loreSentinel: "LORE_SENTINEL_" + "x".repeat(4000),
    regexSentinel: "REGEX_SENTINEL_" + "y".repeat(2000),
    assetSentinel: "ASSET_SENTINEL_" + "z".repeat(2000),
    cjsSentinel: "CJS_SENTINEL_" + "c".repeat(1500),
    bgSentinel: "BG_SENTINEL_" + "b".repeat(1500),
    triggerSentinel: "TRIGGER_SENTINEL_" + "t".repeat(1500),
    toggleSentinel: "TOGGLE_SENTINEL_" + "g".repeat(1000),
  };
}

/**
 * Builds a single lorebook entry carrying the sentinel payload.
 * 센티넬 페이로드를 담은 단일 로어북 항목을 생성한다.
 *
 * @param key - Lorebook entry key. 로어북 항목 키.
 * @param sentinel - Sentinel string. 센티넬 문자열.
 * @returns Lorebook entry object. 로어북 항목 객체.
 */
function buildLoreEntry(key: string, sentinel: string) {
  return {
    key,
    comment: sentinel,
    content: sentinel,
    mode: "normal" as const,
    insertorder: 100,
    alwaysActive: false,
    secondkey: "",
    selective: false,
  };
}

/**
 * Seeds two modules containing large JSON bodies and mixed optional metadata.
 * 대용량 JSON 본문과 혼합된 선택적 메타데이터를 가진 모듈 2개를 시드한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @returns Created module IDs and sentinel substrings. 생성된 모듈 ID와 센티넬 문자열.
 */
async function seedTestModules(storage: SqliteStorage) {
  const sentinels = createSentinels();
  const modA = await storage.module.create("Alpha Module");
  await modA.update({
    description: "Desc Alpha",
    namespace: "ns.alpha",
    folderId: "folder-1",
    hideIcon: true,
    lowLevelAccess: true,
    icon: "icon-data",
    mcp: { url: "https://example.com/mcp" },
    subModel: "sub-1",
    subModelRequestRules: [
      {
        id: "rule-1",
        enabled: true,
        sourceModuleId: modA.id,
        provider: "openai",
        model: "gpt-4o-mini",
      },
    ],
    lorebook: [buildLoreEntry("alpha", sentinels.loreSentinel)],
    regex: [
      {
        comment: sentinels.regexSentinel,
        in: "hello",
        out: sentinels.regexSentinel,
        type: "editdisplay",
      },
    ],
    trigger: [
      {
        comment: sentinels.triggerSentinel,
        type: "display",
        conditions: [],
        effect: [],
      },
    ],
    assets: [["img", sentinels.assetSentinel, "png"]],
    cjs: sentinels.cjsSentinel,
    backgroundEmbedding: sentinels.bgSentinel,
    customModuleToggle: sentinels.toggleSentinel,
  });

  const modB = await storage.module.create("Beta Module");
  await modB.update({
    lorebook: [buildLoreEntry("beta", sentinels.loreSentinel)],
  });

  return { modAId: modA.id, modBId: modB.id, sentinels };
}

/**
 * Resets captured query trace buffers in place.
 * 수집된 쿼리 기록 버퍼를 제자리에서 초기화한다.
 *
 * @param trace - Trace object to reset. 초기화할 기록 객체.
 */
function resetTrace(trace: QueryTrace): void {
  trace.sqls.length = 0;
  trace.rawRows.length = 0;
  trace.jsonRemoveAttempts = 0;
}

/**
 * Opens a temporary real SQLite storage wrapped with a query trace recorder.
 * 쿼리 기록 래퍼가 적용된 임시 실제 SQLite 저장소를 연다.
 *
 * @param dir - Temporary directory path. 임시 디렉터리 경로.
 * @param failJsonRemove - Whether `json_remove` queries should fail. `json_remove` 쿼리 실패 여부.
 * @returns Storage handle and trace recorder. 저장소 핸들과 기록 객체.
 */
async function openTracedStorage(dir: string, failJsonRemove = false) {
  const trace: QueryTrace = { sqls: [], rawRows: [], jsonRemoveAttempts: 0 };
  const executor = wrapInspectingExecutor(
    createNodeSqliteExecutor(join(dir, "test.sqlite")),
    trace,
    failJsonRemove,
  );
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  return { storage, trace };
}

/**
 * Verifies namespace-only projection omits heavy JSON bodies.
 * `namespace` 전용 투영이 대용량 JSON 본문을 제외하는지 검증한다.
 */
async function assertNamespaceProjection(
  storage: SqliteStorage,
  trace: QueryTrace,
  seeded: Awaited<ReturnType<typeof seedTestModules>>,
): Promise<void> {
  resetTrace(trace);
  const nsRows = await storage.module.list(
    { offset: 0, limit: 10 },
    "namespace",
  );
  expect(trace.sqls.some((sql) => sql.includes("json_remove"))).toBe(true);
  const rawNsJson = JSON.stringify(trace.rawRows);
  expect(rawNsJson).not.toContain(seeded.sentinels.loreSentinel);
  expect(rawNsJson).not.toContain(seeded.sentinels.regexSentinel);
  expect(rawNsJson).not.toContain(seeded.sentinels.assetSentinel);
  expect(rawNsJson).not.toContain(seeded.sentinels.cjsSentinel);
  expect(nsRows).toEqual([
    { id: seeded.modAId, position: 0, namespace: "ns.alpha" },
    { id: seeded.modBId, position: 1, namespace: undefined },
  ]);
}

/**
 * Verifies catalog projection preserves metadata types while stripping bodies.
 * 카탈로그 투영이 본문을 제거하면서 메타데이터 타입을 보존하는지 검증한다.
 */
async function assertCatalogProjection(
  storage: SqliteStorage,
  trace: QueryTrace,
  seeded: Awaited<ReturnType<typeof seedTestModules>>,
): Promise<void> {
  resetTrace(trace);
  const catalogRows = await storage.module.list(
    { offset: 0, limit: 10 },
    "name",
    "description",
    "namespace",
    "folderId",
    "hideIcon",
    "icon",
    "mcp",
    "subModel",
    "lowLevelAccess",
    "subModelRequestRules",
  );
  const rawCatalogJson = JSON.stringify(trace.rawRows);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.loreSentinel);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.regexSentinel);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.triggerSentinel);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.assetSentinel);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.cjsSentinel);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.bgSentinel);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.toggleSentinel);

  const alpha = catalogRows[0];
  expect(alpha.id).toBe(seeded.modAId);
  expect(alpha.hideIcon).toBe(true);
  expect(alpha.lowLevelAccess).toBe(true);
  expect(alpha.mcp).toEqual({ url: "https://example.com/mcp" });
  expect(alpha.namespace).toBe("ns.alpha");
  expect(alpha.subModelRequestRules).toHaveLength(1);
  expect(catalogRows[1].namespace).toBeUndefined();
  expect(catalogRows[1].description).toBe("");
}

/**
 * Verifies requesting `lorebook` retains lorebook while stripping other bodies.
 * `lorebook` 요청 시 해당 필드만 유지되고 나머지 본문은 제거되는지 검증한다.
 */
async function assertLorebookProjection(
  storage: SqliteStorage,
  trace: QueryTrace,
  seeded: Awaited<ReturnType<typeof seedTestModules>>,
): Promise<void> {
  resetTrace(trace);
  const loreRows = await storage.module.list(
    { offset: 0, limit: 10 },
    "lorebook",
  );
  const rawLoreJson = JSON.stringify(trace.rawRows);
  expect(rawLoreJson).toContain(seeded.sentinels.loreSentinel);
  expect(rawLoreJson).not.toContain(seeded.sentinels.regexSentinel);
  expect(rawLoreJson).not.toContain(seeded.sentinels.assetSentinel);
  expect(rawLoreJson).not.toContain(seeded.sentinels.triggerSentinel);
  expect(loreRows[0].lorebook).toHaveLength(1);
  expect(loreRows[0].lorebook?.[0]?.content).toBe(seeded.sentinels.loreSentinel);
}

/**
 * Runs the fallback scenario for executors missing `json_remove`.
 * `json_remove`가 없는 실행기에서의 폴백 시나리오를 실행한다.
 */
async function runFallbackScenario(dir: string): Promise<void> {
  const { storage, trace } = await openTracedStorage(dir, true);
  try {
    const { modAId, modBId } = await seedTestModules(storage);
    resetTrace(trace);
    const first = await storage.module.list(
      { offset: 0, limit: 10 },
      "namespace",
    );
    const second = await storage.module.list(
      { offset: 0, limit: 10 },
      "namespace",
    );
    expect(first).toEqual([
      { id: modAId, position: 0, namespace: "ns.alpha" },
      { id: modBId, position: 1, namespace: undefined },
    ]);
    expect(second).toEqual(first);
    expect(trace.jsonRemoveAttempts).toBe(1);
  } finally {
    await storage.close();
  }
}

describe("SQLite module.list JSON projection (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("strips heavy unrequested JSON fields while preserving requested types and optionality", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-module-proj-"));
    tempDirs.push(dir);
    const { storage, trace } = await openTracedStorage(dir);
    try {
      const seeded = await seedTestModules(storage);
      await assertNamespaceProjection(storage, trace, seeded);
      await assertCatalogProjection(storage, trace, seeded);
      await assertLorebookProjection(storage, trace, seeded);
    } finally {
      await storage.close();
    }
  });

  test("falls back transparently and caches when json_remove is unavailable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-module-fallback-"));
    tempDirs.push(dir);
    await runFallbackScenario(dir);
  });
});
