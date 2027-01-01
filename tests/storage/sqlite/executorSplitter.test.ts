// @vitest-environment node

import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { promptFieldsBase } from "../../../drivers/common/projectionBases.ts";
import { splitSqlStatements } from "../../../drivers/sqlite/adapters/executor.ts";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SQLITE_SCHEMA_SQL } from "../../../drivers/sqlite/schemaSql.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";

/**
 * Counts user tables matching the `<schema>__<table>` relational layout.
 * `<schema>__<table>` 관계형 레이아웃에 맞는 사용자 테이블 개수를 센다.
 *
 * @param db - Open real SQLite database handle. 열린 실제 SQLite 데이터베이스 핸들.
 * @returns Number of relational tables in `sqlite_master`. `sqlite_master`의 관계형 테이블 수.
 */
function countRelationalTables(db: DatabaseSync): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name LIKE '%__%' AND name NOT LIKE 'sqlite_%'",
    )
    .get();
  return Number(row?.count ?? 0);
}

/**
 * Reads `last_message_time` for a chat row from `chat__chats`.
 * `chat__chats`에서 지정 채팅의 `last_message_time` 값을 조회한다.
 *
 * @param db - Open real SQLite database handle. 열린 실제 SQLite 데이터베이스 핸들.
 * @param chatId - Chat identifier. 채팅 식별자.
 * @returns Current `last_message_time` value or `null`. 현재 `last_message_time` 값 또는 `null`.
 */
function readLastMessageTime(db: DatabaseSync, chatId: string): number | null {
  const row = db
    .prepare("SELECT last_message_time FROM chat__chats WHERE id = ?")
    .get(chatId);
  const value = row?.last_message_time;
  return typeof value === "number" ? value : null;
}

/**
 * Verifies that insert/update/delete message triggers maintain `chat__chats.last_message_time`.
 * 메시지 삽입·수정·삭제 트리거가 `chat__chats.last_message_time`을 갱신하는지 검증한다.
 *
 * @param db - Initialized real SQLite database handle. 초기화된 실제 SQLite 데이터베이스 핸들.
 */
function assertLastMessageTimeTriggers(db: DatabaseSync): void {
  db.prepare(
    "INSERT INTO character__characters (id, position, kind, name) VALUES (?, ?, ?, ?)",
  ).run("char-1", 0, "character", "Aria");
  db.prepare(
    "INSERT INTO chat__chats (id, character_id, position, name) VALUES (?, ?, ?, ?)",
  ).run("chat-1", "char-1", 0, "Main");

  db.prepare(
    `INSERT INTO chat__messages (chat_id, id, position, role, content_text, sent_time)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("chat-1", "msg-1", 0, "user", "hello", 1000);
  expect(readLastMessageTime(db, "chat-1")).toBe(1000);

  db.prepare(
    "UPDATE chat__messages SET sent_time = ? WHERE chat_id = ? AND id = ?",
  ).run(2500, "chat-1", "msg-1");
  expect(readLastMessageTime(db, "chat-1")).toBe(2500);

  db.prepare("DELETE FROM chat__messages WHERE chat_id = ? AND id = ?").run(
    "chat-1",
    "msg-1",
  );
  expect(readLastMessageTime(db, "chat-1")).toBeNull();
}

/**
 * Verifies that `splitSqlStatements(SQLITE_SCHEMA_SQL)` preserves triggers and
 * executes cleanly statement-by-statement on a real SQLite database.
 * `splitSqlStatements(SQLITE_SCHEMA_SQL)`가 트리거를 보존하고 실제 SQLite
 * 데이터베이스에서 문장별 실행이 정상 동작하는지 검증한다.
 */
function verifySchemaSplitter(): void {
  const statements = splitSqlStatements(SQLITE_SCHEMA_SQL);
  const triggers = statements.filter((statement) =>
    /^CREATE\s+TRIGGER\b/i.test(statement),
  );
  expect(triggers).toHaveLength(3);
  for (const trigger of triggers) {
    expect(trigger).toMatch(/\bBEGIN\b[\s\S]*\bEND$/i);
  }

  const db = new DatabaseSync(":memory:");
  try {
    for (const statement of statements) {
      db.exec(statement);
    }

    // 100 relational schema tables + 2 SQLite control tables (write_guards, audit_context).
    expect(countRelationalTables(db)).toBe(102);

    const view = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'chat__all_messages'",
      )
      .get();
    expect(view?.name).toBe("chat__all_messages");

    const triggerRows = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name ASC",
      )
      .all();
    expect(triggerRows.map((row) => row.name)).toEqual([
      "messages_last_message_time_after_delete",
      "messages_last_message_time_after_insert",
      "messages_last_message_time_after_update",
    ]);

    assertLastMessageTimeTriggers(db);
  } finally {
    db.close();
  }
}

/**
 * Verifies nested `CASE/END`, escaped quotes, and comment edge cases inside triggers.
 * 트리거 내부의 중첩 `CASE/END`, 이스케이프 따옴표, 주석 경계 사례를 검증한다.
 */
function verifyTriggerEdgeCases(): void {
  const script = [
    "-- line comment with semicolon;",
    "/*/ still comment; */",
    "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT, status TEXT);",
    "INSERT INTO items (id, label, status) VALUES (1, 'it''s; fine', 'new');",
    `CREATE TEMP TRIGGER items_after_insert
     AFTER INSERT ON items
     BEGIN
       UPDATE items
          SET status = CASE WHEN NEW.label = 'end; here' THEN 'done' ELSE 'open' END
        WHERE id = NEW.id;
       UPDATE items SET label = label || ';' WHERE id = NEW.id;
     END;`,
    "INSERT INTO items (id, label, status) VALUES (2, 'end; here', 'new');",
  ].join("\n");

  const statements = splitSqlStatements(script);
  expect(statements).toHaveLength(4);
  expect(statements[2]).toMatch(/^CREATE TEMP TRIGGER\b[\s\S]*\bEND$/);

  const db = new DatabaseSync(":memory:");
  try {
    for (const statement of statements) {
      db.exec(statement);
    }
    const rows = db
      .prepare("SELECT id, label, status FROM items ORDER BY id ASC")
      .all();
    expect(rows).toEqual([
      { id: 1, label: "it's; fine", status: "new" },
      { id: 2, label: "end; here;", status: "done" },
    ]);
  } finally {
    db.close();
  }
}

describe("splitSqlStatements trigger-aware DDL splitting", () => {
  test("preserves all schema triggers and executes SQLITE_SCHEMA_SQL statement-by-statement", () => {
    verifySchemaSplitter();
  });

  test("handles nested CASE/END inside triggers, escaped quotes, and comments", () => {
    verifyTriggerEdgeCases();
  });
});

describe("SqliteStorage spread-safe domain bindings", () => {
  test("preserves own methods after object spread for all wrapped domains", async () => {
    const executor = await createNodeSqliteExecutor(":memory:");
    const storage = new SqliteStorage(executor, "node-sqlite");
    try {
      await storage.init();

      const authorNote = { ...storage.authorNote };
      const authorNoteScriptWrite = { ...storage.authorNote.scriptWrite };
      expect(await authorNote.count()).toBe(1);
      await authorNoteScriptWrite.set(true);
      expect(await authorNoteScriptWrite.get()).toBe(true);

      const branch = { ...storage.branch };
      expect(await branch.list("missing-chat")).toEqual([]);

      const plugin = { ...storage.plugin };
      const pluginScript = { ...storage.plugin.script };
      expect(await plugin.loadAll()).toEqual([]);
      expect(await pluginScript.load("missing-plugin")).toBeNull();

      const lorebook = { ...storage.lorebook };
      expect(await lorebook.count()).toBe(0);

      const script = { ...storage.script };
      expect(await script.count()).toBe(0);

      const prompt = { ...storage.prompt };
      expect(await prompt.read()).toEqual(promptFieldsBase());

      const pluginCustomStorage = { ...storage.pluginCustomStorage };
      await pluginCustomStorage.set("k", "v");
      expect(await pluginCustomStorage.get("k")).toBe("v");
      expect(await pluginCustomStorage.count()).toBe(1);
    } finally {
      await storage.close();
    }
  });
});
