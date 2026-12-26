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
 * Recorded SQL trace collected from a real SQLite executor wrapper.
 * 실제 SQLite 실행기 래퍼에서 수집한 SQL 실행 기록.
 */
interface EntityTrace {
  sqls: string[];
  rawRows: JsonObject[][];
}

/**
 * Wraps a real SQLite executor to inspect executed queries and returned rows.
 * 실행된 쿼리와 반환 행을 검사하도록 실제 SQLite 실행기를 감싼다.
 *
 * @param inner - Real SQLite executor. 실제 SQLite 실행기.
 * @param trace - Mutable query trace accumulator. 가변 쿼리 기록 객체.
 * @returns Wrapped executor sharing the same connection. 동일 연결을 공유하는 래퍼 실행기.
 */
function wrapEntityTracer(
  inner: ISqliteExecutor,
  trace: EntityTrace,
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
      inner.transaction((tx) => fn(wrapEntityTracer(tx, trace))),
    close: () => inner.close(),
  };
}

/**
 * Resets captured query trace buffers in place.
 * 수집된 쿼리 기록 버퍼를 제자리에서 초기화한다.
 *
 * @param trace - Trace object to reset. 초기화할 기록 객체.
 */
function resetTrace(trace: EntityTrace): void {
  trace.sqls.length = 0;
  trace.rawRows.length = 0;
}

/**
 * Opens a temporary real SQLite storage with query tracing enabled.
 * 쿼리 추적이 활성화된 임시 실제 SQLite 저장소를 연다.
 *
 * @param dir - Temporary directory path. 임시 디렉터리 경로.
 * @returns Storage instance and trace recorder. 저장소 인스턴스와 기록 객체.
 */
async function openTracedDb(dir: string) {
  const trace: EntityTrace = { sqls: [], rawRows: [] };
  const executor = wrapEntityTracer(
    createNodeSqliteExecutor(join(dir, "test.sqlite")),
    trace,
  );
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  return { storage, trace };
}

/**
 * Seeded character/chat identifiers and heavy sentinel payloads.
 * 시드된 캐릭터·채팅 식별자와 대용량 센티넬 페이로드.
 */
interface SeededEntities {
  charId: string;
  chatId: string;
  charSentinel: string;
  chatSentinel: string;
}

/**
 * Seeds a character and chat containing large normalized child payloads and small metadata.
 * 대용량 정규화 자식 페이로드와 경량 메타데이터를 가진 캐릭터·채팅을 시드한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @returns Created IDs and sentinel strings. 생성된 ID와 센티넬 문자열.
 */
async function seedEntities(storage: SqliteStorage): Promise<SeededEntities> {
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
 * Asserts that no traced SQL query references `json_remove` or `data_json`.
 * 추적된 SQL 쿼리에 `json_remove` 또는 `data_json`이 포함되지 않았음을 검증한다.
 *
 * @param trace - Recorded SQL trace. 기록된 SQL 추적 객체.
 */
function assertNoLegacyJsonSql(trace: EntityTrace): void {
  expect(trace.sqls.some((sql) => /json_remove|data_json/i.test(sql))).toBe(
    false,
  );
}

/**
 * Verifies lightweight character field projections avoid legacy JSON and heavy child tables.
 * 경량 캐릭터 필드 투영이 레거시 JSON과 대용량 자식 테이블을 회피하는지 검증한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @param trace - Mutable query trace accumulator. 가변 쿼리 기록 객체.
 * @param seeded - Seeded entity identifiers and sentinels. 시드된 엔티티 식별자와 센티넬.
 */
async function assertCharacterProjections(
  storage: SqliteStorage,
  trace: EntityTrace,
  seeded: SeededEntities,
): Promise<void> {
  resetTrace(trace);
  expect(await storage.character.read(seeded.charId, "name")).toEqual({
    name: "Heavy Hero",
  });
  assertNoLegacyJsonSql(trace);
  expect(
    trace.sqls.some((sql) =>
      /character__(?:lore_entries|assets|scripts)/i.test(sql),
    ),
  ).toBe(false);

  resetTrace(trace);
  expect(
    await storage.character.read(seeded.charId, "type", "chaId"),
  ).toEqual({ type: "character", chaId: seeded.charId });
  assertNoLegacyJsonSql(trace);

  resetTrace(trace);
  const lightChar = await storage.character.read(
    seeded.charId,
    "modules",
    "viewScreen",
    "defaultVariables",
  );
  assertNoLegacyJsonSql(trace);
  expect(
    trace.sqls.some((sql) =>
      /character__(?:lore_entries|assets|scripts)/i.test(sql),
    ),
  ).toBe(false);
  expect(JSON.stringify(trace.rawRows)).not.toContain(seeded.charSentinel);
  expect(lightChar).toEqual({
    modules: ["m1"],
    viewScreen: "emotion",
    defaultVariables: "hp=10",
  });
}

/**
 * Verifies lightweight chat field projections avoid legacy JSON and heavy child tables.
 * 경량 채팅 필드 투영이 레거시 JSON과 대용량 자식 테이블을 회피하는지 검증한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @param trace - Mutable query trace accumulator. 가변 쿼리 기록 객체.
 * @param seeded - Seeded entity identifiers and sentinels. 시드된 엔티티 식별자와 센티넬.
 */
async function assertChatProjections(
  storage: SqliteStorage,
  trace: EntityTrace,
  seeded: SeededEntities,
): Promise<void> {
  resetTrace(trace);
  expect(
    await storage.chat.read(seeded.chatId, "name", "position"),
  ).toEqual({ name: "Heavy Chat", position: 0 });
  assertNoLegacyJsonSql(trace);

  resetTrace(trace);
  const lightChat = await storage.chat.read(
    seeded.chatId,
    "modules",
    "bindedPersona",
  );
  assertNoLegacyJsonSql(trace);
  expect(
    trace.sqls.some((sql) =>
      /chat__(?:lore_entries|script_state|memory)/i.test(sql),
    ),
  ).toBe(false);
  expect(JSON.stringify(trace.rawRows)).not.toContain(seeded.chatSentinel);
  expect(lightChat).toEqual({ modules: ["m2"], bindedPersona: "p1" });
}

describe("SQLite character & chat normalized projection (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads lightweight character and chat fields without json_remove or heavy child tables", async () => {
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
});
