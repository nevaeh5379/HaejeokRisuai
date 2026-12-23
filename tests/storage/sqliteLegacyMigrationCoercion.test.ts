// @vitest-environment node

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";

const FIXTURES_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
);

/**
 * Loads the legacy v3 SQLite schema fixture SQL.
 * 레거시 v3 SQLite 스키마 픽스처 SQL을 불러온다.
 *
 * @returns Legacy v3 DDL SQL string. 레거시 v3 DDL SQL 문자열.
 */
function loadLegacyV3Schema(): string {
  return readFileSync(join(FIXTURES_DIR, "legacyV3Schema.sql"), "utf8");
}

/**
 * Seeds a legacy v3 database whose dynamically-typed SQLite columns contain
 * stringified timestamps, ISO dates, empty strings, and malformed numbers.
 * 동적 타입 SQLite 컬럼에 문자열 타임스탬프·ISO 날짜·빈 문자열·잘못된 숫자가
 * 들어 있는 레거시 v3 데이터베이스를 시드한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 */
function seedLegacyV3MismatchedColumnTypes(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(loadLegacyV3Schema());
    // Keep the seeded chat timestamp intact instead of letting the message trigger replace it.
    // 메시지 삽입 트리거가 시드된 채팅 타임스탬프를 대체하지 않도록 한다.
    db.prepare(
      "UPDATE system_write_guards SET suppressed = 1 WHERE key = 'last_message_time'",
    ).run();
    db.prepare(
      "UPDATE system_storage_meta SET revision = 4, initialized = 1 WHERE singleton = 1",
    ).run();
    db.prepare(
      `INSERT INTO characters
        (id, position, kind, name, image, trash_time, creation_time, modification_time, last_interaction_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "char-coerced",
      0,
      "character",
      "Coerced Character",
      null,
      "",
      "2024-05-01T00:00:00.000Z",
      "1714521600000",
      "not-a-timestamp",
    );
    db.prepare(
      `INSERT INTO chats (id, character_id, position, name, note, folder_id, last_message_time)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "chat-coerced",
      "char-coerced",
      0,
      "Coerced Chat",
      "",
      null,
      "invalid-date",
    );
    db.prepare(
      `INSERT INTO messages
        (chat_id, id, position, role, content_text, sent_time, input_tokens, output_tokens)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "chat-coerced",
      "msg-coerced",
      0,
      "char",
      "hello",
      "1714521600500",
      "",
      "not-a-number",
    );
  } finally {
    db.close();
  }
}

/**
 * Verifies that migrating a legacy v3 database with mismatched SQLite column
 * storage classes succeeds without `ZodError` and coerces timestamps cleanly.
 * SQLite 컬럼 타입이 어긋난 레거시 v3 데이터베이스가 `ZodError` 없이
 * 마이그레이션되고 타임스탬프가 올바르게 변환되는지 검증한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 */
async function assertLegacyV3MismatchedColumnTypes(
  dbPath: string,
): Promise<void> {
  const storage = new SqliteStorage(
    createNodeSqliteExecutor(dbPath),
    "node-sqlite",
  );
  await storage.init();
  try {
    const character = await storage.character.read(
      "char-coerced",
      "name",
      "creation_date",
      "modification_date",
      "trashTime",
      "lastInteraction",
    );
    expect(character.name).toBe("Coerced Character");
    expect(character.creation_date).toBe(Date.parse("2024-05-01T00:00:00.000Z"));
    expect(character.modification_date).toBe(1714521600000);
    expect(character.trashTime).toBeUndefined();
    expect(character.lastInteraction).toBeUndefined();

    const chat = await storage.chat.read("chat-coerced", "lastDate");
    expect(chat.lastDate).toBe(1714521600500);

    const messages = await storage.message.list("chat-coerced");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.data).toBe("hello");
    expect(messages[0]?.time).toBe(1714521600500);
  } finally {
    await storage.close();
  }
}

describe("SQLite legacy migration scalar coercion (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("coerces legacy v3 dynamically-typed SQLite columns without ZodError", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-coerced-v3-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "risuai-local.sqlite3");
    seedLegacyV3MismatchedColumnTypes(dbPath);
    await assertLegacyV3MismatchedColumnTypes(dbPath);
  });
});
