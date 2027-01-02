import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import type { ISqliteExecutor } from "../../drivers/sqlite/adapters/executor.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import {
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import { syncActiveChatVarSnapshot } from "src/ts/parser/chatVar.svelte";
import { ParseMarkdown } from "src/ts/parser/parseMarkdownFlow";
import { resetScriptCache } from "src/ts/process/scripts/scripts";
import type { CharacterParseFields } from "src/ts/character/characterParseFields";
import type { triggerscript } from "@risuai/protocol/domain/database.ts";

/**
 * Tracks SQL queries executed against a real SQLite connection during parsing.
 * 파싱 중 실제 SQLite 연결에서 실행된 SQL 쿼리를 추적한다.
 */
interface ParseQueryCounters {
  total: number;
  moduleQueries: number;
  messageQueries: number;
}

/**
 * Wraps a real `node:sqlite` executor to count SQL queries by target table.
 * 실제 `node:sqlite` 실행기를 감싸 대상 테이블별 SQL 쿼리 횟수를 집계한다.
 *
 * @param inner - Real SQLite executor. 실제 SQLite 실행기.
 * @param counters - Mutable counter record. 가변 카운터 객체.
 * @returns Wrapped executor sharing the same database connection. 동일 DB 연결을 공유하는 래퍼 실행기.
 */
function wrapCountingExecutor(
  inner: ISqliteExecutor,
  counters: ParseQueryCounters,
): ISqliteExecutor {
  return {
    query(sql, params) {
      counters.total += 1;
      if (/\bFROM\s+"?(?:modules|system__module_records)"?\b/i.test(sql)) { counters.moduleQueries += 1; }
      if (/\b(?:FROM|JOIN)\s+"?(?:messages|chat__messages)"?\b/i.test(sql)) counters.messageQueries += 1;
      return inner.query(sql, params);
    },
    execute: (sql, params) => inner.execute(sql, params),
    execBatch: (sql) => inner.execBatch(sql),
    transaction: (fn) =>
      inner.transaction((tx) => fn(wrapCountingExecutor(tx, counters))),
    close: () => inner.close(),
  };
}

/**
 * Resets query counters to zero before measuring a parse batch.
 * 파싱 배치 측정 전에 쿼리 카운터를 0으로 초기화한다.
 *
 * @param counters - Counter record to clear. 초기화할 카운터 객체.
 */
function resetCounters(counters: ParseQueryCounters): void {
  counters.total = 0;
  counters.moduleQueries = 0;
  counters.messageQueries = 0;
}

/**
 * Builds a large filler lorebook entry to mimic real module payload sizes.
 * 실제 모듈 페이로드 크기를 모사하는 대용량 로어북 항목을 생성한다.
 *
 * @param index - Module index. 모듈 인덱스.
 * @returns Lorebook entry array. 로어북 항목 배열.
 */
function buildHeavyLorebook(index: number) {
  return [
    {
      key: `k${index}`,
      comment: `c${index}`,
      content: "LORE_".repeat(400),
      mode: "normal" as const,
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    },
  ];
}

/**
 * Seeds 20 modules (2 enabled, 18 disabled), optionally attaching a display
 * trigger to the first enabled module.
 * 모듈 20개(활성 2개, 비활성 18개)를 시드하며 선택적으로 첫 활성 모듈에
 * display 트리거를 추가한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @param extraTriggers - Optional display triggers for the first enabled module. 첫 활성 모듈에 추가할 display 트리거.
 * @returns Enabled module IDs. 활성 모듈 ID 목록.
 */
async function seedModules(
  storage: SqliteStorage,
  extraTriggers: triggerscript[] = [],
): Promise<string[]> {
  const enabledIds: string[] = [];
  for (let i = 0; i < 20; i++) {
    const mod = await storage.module.create(`Module ${i}`);
    await mod.update({
      lorebook: buildHeavyLorebook(i),
      regex:
        i === 0
          ? [
              {
                comment: "Display tag transform",
                in: "\\[TAG\\]",
                out: "TRANSFORMED",
                type: "editdisplay",
              },
            ]
          : [],
      trigger: i === 0 ? extraTriggers : [],
    });
    if (i < 2) enabledIds.push(mod.id);
  }
  return enabledIds;
}

/**
 * Seeds a character, chat, preset, and 12 messages linked to the enabled modules.
 * 활성 모듈과 연결된 캐릭터, 채팅, 프리셋, 메시지 12개를 시드한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 * @param enabledIds - Enabled module IDs. 활성 모듈 ID 목록.
 * @returns Simple character argument, execution target, and message texts. 단순 캐릭터 인자, 실행 대상, 메시지 본문 목록.
 */
async function seedConversation(
  storage: SqliteStorage,
  enabledIds: string[],
) {
  const charHandle = await storage.character.create("Parser Hero");
  await charHandle.update({ modules: enabledIds, triggerscript: [] });
  const chatHandle = await storage.chat.create(charHandle.id, "Bench Chat");
  const presetHandle = await storage.preset.create("Default");
  await storage.preset.active.set(presetHandle.id);

  const messages: string[] = [];
  for (let i = 0; i < 12; i++) {
    const text = `Message ${i} [TAG]`;
    messages.push(text);
    await storage.message.create(chatHandle.id, {
      chatId: `msg-${i}`,
      illustrations: [],
      role: i % 2 === 0 ? "user" : "char",
      data: text,
      saying: "",
      time: 0,
      generationInfo: {},
      promptInfo: {},
      name: "",
      otherUser: false,
      disabled: false,
      isComment: false,
    });
  }

  selectCharacter(charHandle.id, chatHandle.id);
  await syncActiveChatVarSnapshot();

  const simpleChar: CharacterParseFields = {
    type: "character",
    chaId: charHandle.id,
    name: "Parser Hero",
    image: "",
    largePortrait: false,
    firstMessage: "",
    alternateGreetings: [],
    desc: "",
    backgroundHTML: "",
    globalLore: [],
    lowLevelAccess: false,
    customscript: [],
    triggerscript: [],
    modules: enabledIds,
    additionalAssets: [],
    virtualscript: "",
    emotionImages: [],
    hideChatIcon: false,
    replaceGlobalNote: "",
    defaultVariables: "",
  };
  return {
    simpleChar,
    target: { characterId: charHandle.id, chatId: chatHandle.id },
    messages,
  };
}

/**
 * Builds a minimal display trigger script that replaces `DISPLAY_MARKER`.
 * `DISPLAY_MARKER`를 치환하는 최소 display 트리거 스크립트를 생성한다.
 *
 * @returns Display trigger definition. display 트리거 정의.
 */
function createDisplayTrigger(): triggerscript {
  return {
    comment: "Mark display output",
    type: "display",
    conditions: [],
    effect: [
      {
        type: "v2SetDisplayState",
        value: "TRIGGER_APPLIED",
        valueType: "value",
        indent: 0,
      },
    ],
  };
}

/**
 * Opens a temporary real SQLite storage wrapped with query counters.
 * 쿼리 카운터 래퍼가 적용된 임시 실제 SQLite 저장소를 연다.
 *
 * @param dir - Temporary directory hosting the database file. 데이터베이스 파일을 저장할 임시 디렉터리.
 * @returns Storage instance and query counters. 저장소 인스턴스와 쿼리 카운터.
 */
async function openCountedStorage(dir: string) {
  const counters: ParseQueryCounters = {
    total: 0,
    moduleQueries: 0,
    messageQueries: 0,
  };
  const executor = wrapCountingExecutor(
    createNodeSqliteExecutor(join(dir, "test.sqlite")),
    counters,
  );
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  setSqlStorageForTesting(storage);
  return { storage, counters };
}

describe("ParseMarkdown query coalescing and trigger fast-path (real SQLite)", () => {
  const tempDirs: string[] = [];
  let activeStorage: SqliteStorage | null = null;

  afterEach(async () => {
    clearActiveSelection();
    resetScriptCache();
    setSqlStorageForTesting(null);
    if (activeStorage) {
      await activeStorage.close();
      activeStorage = null;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("coalesces module queries and skips message history reads when no display/Lua trigger exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-parse-qcount-"));
    tempDirs.push(dir);
    const { storage, counters } = await openCountedStorage(dir);
    activeStorage = storage;
    const enabledIds = await seedModules(storage);
    const { simpleChar, target, messages } = await seedConversation(storage, enabledIds);
    resetScriptCache();
    resetCounters(counters);

    const rendered = await Promise.all(
      messages.map((text, idx) =>
        ParseMarkdown(text, simpleChar, "notrim", idx, {}, target),
      ),
    );
    expect(rendered).toHaveLength(12);
    for (let i = 0; i < rendered.length; i++) {
      expect(rendered[i]).toContain(`Message ${i}`);
      expect(rendered[i]).toContain("TRANSFORMED");
    }
    expect(counters.moduleQueries).toBeLessThanOrEqual(3);
    expect(counters.messageQueries).toBe(0);
  });

  test("still runs module display triggers when present", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-parse-qcount-"));
    tempDirs.push(dir);
    const { storage, counters } = await openCountedStorage(dir);
    activeStorage = storage;
    const enabledIds = await seedModules(storage, [createDisplayTrigger()]);
    const { simpleChar, target } = await seedConversation(storage, enabledIds);

    resetScriptCache();
    resetCounters(counters);

    const rendered = await ParseMarkdown(
      "Original text",
      simpleChar,
      "notrim",
      0,
      {},
      target,
    );

    expect(rendered).toContain("TRIGGER_APPLIED");
    expect(counters.messageQueries).toBeGreaterThan(0);
  });
});
