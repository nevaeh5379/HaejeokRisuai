// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import type { ISqliteExecutor } from "../../../drivers/sqlite/adapters/executor.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";

/**
 * Recorded query trace captured from an inspecting SQLite executor wrapper.
 * 검사형 SQLite 실행기 래퍼에서 수집한 쿼리 실행 기록.
 */
interface QueryTrace {
  sqls: string[];
  rawRows: JsonObject[][];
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
 * Wraps a real `node:sqlite` executor to record SQL queries and raw rows.
 * SQL 쿼리와 원시 행을 기록하도록 실제 `node:sqlite` 실행기를 감싼다.
 *
 * @param inner - Real SQLite executor. 실제 SQLite 실행기.
 * @param trace - Mutable query trace accumulator. 가변 쿼리 기록 객체.
 * @returns Wrapped executor sharing the same connection. 동일 연결을 공유하는 래퍼 실행기.
 */
function wrapInspectingExecutor(
  inner: ISqliteExecutor,
  trace: QueryTrace,
): ISqliteExecutor {
  return {
    async query(sql, params) {
      trace.sqls.push(sql);
      const rows = await inner.query(sql, params);
      trace.rawRows.push(rows);
      return rows;
    },
    execute: (sql, params) => inner.execute(sql, params),
    execBatch: (sql) => inner.execBatch(sql),
    transaction: (fn) =>
      inner.transaction((tx) => fn(wrapInspectingExecutor(tx, trace))),
    close: () => inner.close(),
  };
}

/**
 * Generates sentinel strings used across heavy module properties.
 * 대용량 모듈 프로퍼티 전반에 사용할 센티넬 문자열을 생성한다.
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
 * Seeded module identifiers and sentinel strings for projection assertions.
 * 투영 검증에 사용하는 시드 모듈 식별자와 센티넬 문자열.
 */
interface SeededModules {
  modAId: string;
  modBId: string;
  sentinels: ModuleSentinels;
}

/**
 * Seeds two modules containing large bodies and mixed optional metadata.
 * 대용량 본문과 혼합된 선택적 메타데이터를 가진 모듈 2개를 시드한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @returns Created module IDs and sentinel substrings. 생성된 모듈 ID와 센티넬 문자열.
 */
async function seedTestModules(storage: SqliteStorage): Promise<SeededModules> {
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
}

/**
 * Verifies single-column `namespace` module list projection avoids legacy JSON and heavy payloads.
 * 단일 컬럼 `namespace` 모듈 목록 투영이 레거시 JSON과 대용량 페이로드를 회피하는지 검증한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @param trace - Mutable query trace accumulator. 가변 쿼리 기록 객체.
 * @param seeded - Seeded module IDs and sentinels. 시드된 모듈 ID와 센티넬.
 */
async function assertNamespaceProjection(
  storage: SqliteStorage,
  trace: QueryTrace,
  seeded: SeededModules,
): Promise<void> {
  resetTrace(trace);
  const nsRows = await storage.module.list(
    { offset: 0, limit: 10 },
    "namespace",
  );
  expect(trace.sqls.some((sql) => /json_remove|data_json/i.test(sql))).toBe(
    false,
  );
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
 * Verifies catalog metadata projection for `module.list` avoids legacy JSON and heavy payloads.
 * `module.list` 카탈로그 메타데이터 투영이 레거시 JSON과 대용량 페이로드를 회피하는지 검증한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @param trace - Mutable query trace accumulator. 가변 쿼리 기록 객체.
 * @param seeded - Seeded module IDs and sentinels. 시드된 모듈 ID와 센티넬.
 */
async function assertCatalogProjection(
  storage: SqliteStorage,
  trace: QueryTrace,
  seeded: SeededModules,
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
  );
  expect(trace.sqls.some((sql) => /json_remove|data_json/i.test(sql))).toBe(
    false,
  );
  const rawCatalogJson = JSON.stringify(trace.rawRows);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.loreSentinel);
  expect(rawCatalogJson).not.toContain(seeded.sentinels.cjsSentinel);
  expect(catalogRows[0]).toMatchObject({
    id: seeded.modAId,
    position: 0,
    name: "Alpha Module",
    description: "Desc Alpha",
    namespace: "ns.alpha",
    folderId: "folder-1",
    hideIcon: true,
    lowLevelAccess: true,
    icon: "icon-data",
    mcp: { url: "https://example.com/mcp" },
    subModel: "sub-1",
  });
  expect(catalogRows[1]).toMatchObject({
    id: seeded.modBId,
    position: 1,
    name: "Beta Module",
  });
}

describe("SQLite module.list normalized projection (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("projects lightweight module metadata from system__modules without json_remove or heavy value tables", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-mod-proj-"));
    tempDirs.push(dir);
    const trace: QueryTrace = { sqls: [], rawRows: [] };
    const executor = wrapInspectingExecutor(
      createNodeSqliteExecutor(join(dir, "test.sqlite")),
      trace,
    );
    const storage = new SqliteStorage(executor, "node-sqlite");
    await storage.init();

    try {
      const seeded = await seedTestModules(storage);
      await assertNamespaceProjection(storage, trace, seeded);
      await assertCatalogProjection(storage, trace, seeded);
    } finally {
      await storage.close();
    }
  });
});
