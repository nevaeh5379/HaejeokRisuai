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
 * Recorded SQL trace collected from a real SQLite executor wrapper.
 * 실제 SQLite 실행기 래퍼에서 수집한 SQL 실행 기록.
 */
interface EntityTrace {
  sqls: string[];
  rawRows: JsonObject[][];
  jsonRemoveAttempts: number;
}

/**
 * Wraps a real SQLite executor to inspect queries and optionally simulate
 * missing `json_remove` support.
 * 실제 SQLite 실행기를 감싸 쿼리를 기록하고 선택적으로 `json_remove` 미지원
 * 환경을 시뮬레이션한다.
 */
function wrapEntityTracer(
  inner: ISqliteExecutor,
  trace: EntityTrace,
  failJsonRemove = false,
): ISqliteExecutor {
  return {
    async query(sql, params) {
      trace.sqls.push(sql);
      if (sql.includes("json_remove")) {
        trace.jsonRemoveAttempts += 1;
        if (failJsonRemove) throw new Error("no such function: json_remove");
      }
      const rows = await inner.query(sql, params);
      trace.rawRows.push(rows);
      return rows;
    },
    execute: (sql, params) => inner.execute(sql, params),
    execBatch: (sql) => inner.execBatch(sql),
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn(wrapEntityTracer(tx, trace, failJsonRemove)),
      ),
    close: () => inner.close(),
  };
}

/**
 * Resets captured query trace buffers in place.
 * 수집된 쿼리 기록 버퍼를 제자리에서 초기화한다.
 */
function resetTrace(trace: EntityTrace): void {
  trace.sqls.length = 0;
  trace.rawRows.length = 0;
  trace.jsonRemoveAttempts = 0;
}

/**
 * Opens a temporary real SQLite storage with query tracing enabled.
 * 쿼리 추적이 활성화된 임시 실제 SQLite 저장소를 연다.
 */
async function openTracedDb(dir: string, failJsonRemove = false) {
  const trace: EntityTrace = { sqls: [], rawRows: [], jsonRemoveAttempts: 0 };
  const executor = wrapEntityTracer(
    createNodeSqliteExecutor(join(dir, "test.sqlite")),
    trace,
    failJsonRemove,
  );
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  return { storage, trace };
}

/**
 * Seeds a character and chat containing large JSON payloads and small metadata.
 * 대용량 JSON 본문과 경량 메타데이터를 가진 캐릭터·채팅을 시드한다.
 */
async function seedEntities(storage: SqliteStorage) {
  const charSentinel = "CHAR_HEAVY_" + "a".repeat(3000);
  const chatSentinel = "CHAT_HEAVY_" + "b".repeat(3000);
  const charHandle = await storage.character.create("Heavy Hero");
  await charHandle.update({
    modules: ["m1"],
    viewScreen: "emotion",
    defaultVariables: "hp=10",
    firstMessage: charSentinel,
    desc: charSentinel,
    backgroundHTML: charSentinel,
    additionalAssets: [["img", charSentinel, "png"]],
    globalLore: [
      {
        key: "hero",
        comment: charSentinel,
        content: charSentinel,
        mode: "normal",
        insertorder: 100,
        alwaysActive: false,
        secondkey: "",
        selective: false,
      },
    ],
  });
  const chatHandle = await storage.chat.create(charHandle.id, "Heavy Chat");
  await chatHandle.update({
    modules: ["m2"],
    bindedPersona: "p1",
    scriptstate: { heavy: chatSentinel },
    hypaV3Data: { chunks: [], summaries: [] },
    localLore: [
      {
        key: "local",
        comment: chatSentinel,
        content: chatSentinel,
        mode: "normal",
        insertorder: 100,
        alwaysActive: false,
        secondkey: "",
        selective: false,
      },
    ],
  });
  return {
    charId: charHandle.id,
    chatId: chatHandle.id,
    charSentinel,
    chatSentinel,
  };
}

/**
 * Verifies character column-only and `json_remove` projections.
 * 캐릭터 컬럼 전용 투영과 `json_remove` 투영을 검증한다.
 */
async function assertCharacterProjections(
  storage: SqliteStorage,
  trace: EntityTrace,
  seeded: Awaited<ReturnType<typeof seedEntities>>,
): Promise<void> {
  resetTrace(trace);
  const nameOnly = await storage.character.read(seeded.charId, "name");
  expect(nameOnly).toEqual({ name: "Heavy Hero" });
  expect(trace.sqls.some((sql) => sql.includes("data_json"))).toBe(false);

  resetTrace(trace);
  const typeAndId = await storage.character.read(seeded.charId, "type", "chaId");
  expect(typeAndId).toEqual({ type: "character", chaId: seeded.charId });
  expect(trace.sqls.some((sql) => sql.includes("data_json"))).toBe(false);

  resetTrace(trace);
  const lightJson = await storage.character.read(
    seeded.charId,
    "modules",
    "viewScreen",
    "defaultVariables",
  );
  expect(trace.sqls.some((sql) => sql.includes("json_remove"))).toBe(true);
  expect(JSON.stringify(trace.rawRows)).not.toContain(seeded.charSentinel);
  expect(lightJson).toEqual({
    modules: ["m1"],
    viewScreen: "emotion",
    defaultVariables: "hp=10",
  });
}

/**
 * Verifies chat column-only and `json_remove` projections.
 * 채팅 컬럼 전용 투영과 `json_remove` 투영을 검증한다.
 */
async function assertChatProjections(
  storage: SqliteStorage,
  trace: EntityTrace,
  seeded: Awaited<ReturnType<typeof seedEntities>>,
): Promise<void> {
  resetTrace(trace);
  const metaOnly = await storage.chat.read(seeded.chatId, "name", "position");
  expect(metaOnly).toEqual({ name: "Heavy Chat", position: 0 });
  expect(trace.sqls.some((sql) => sql.includes("data_json"))).toBe(false);

  resetTrace(trace);
  const lightJson = await storage.chat.read(
    seeded.chatId,
    "modules",
    "bindedPersona",
  );
  expect(trace.sqls.some((sql) => sql.includes("json_remove"))).toBe(true);
  expect(JSON.stringify(trace.rawRows)).not.toContain(seeded.chatSentinel);
  expect(lightJson).toEqual({ modules: ["m2"], bindedPersona: "p1" });
}

describe("SQLite character & chat lightweight projection (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("omits data_json for column keys and strips heavy fields via json_remove", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-entity-proj-"));
    tempDirs.push(dir);
    const { storage, trace } = await openTracedDb(dir);
    try {
      const seeded = await seedEntities(storage);
      await assertCharacterProjections(storage, trace, seeded);
      await assertChatProjections(storage, trace, seeded);
    } finally {
      await storage.close();
    }
  });

  test("falls back cleanly and caches when json_remove is unavailable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-entity-fallback-"));
    tempDirs.push(dir);
    const { storage, trace } = await openTracedDb(dir, true);
    try {
      const seeded = await seedEntities(storage);
      resetTrace(trace);
      await storage.character.read(seeded.charId, "modules");
      await storage.character.read(seeded.charId, "modules");
      expect(trace.jsonRemoveAttempts).toBe(1);

      resetTrace(trace);
      await storage.chat.read(seeded.chatId, "modules");
      await storage.chat.read(seeded.chatId, "modules");
      expect(trace.jsonRemoveAttempts).toBe(1);
    } finally {
      await storage.close();
    }
  });
});
