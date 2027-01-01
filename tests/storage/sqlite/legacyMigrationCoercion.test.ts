// @vitest-environment node

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";

const LEGACY_V3_DDL_URL = new URL(
  "./fixtures/legacyV3Schema.sql",
  import.meta.url,
);

const COERCED_FIXTURE_SQL = `
  -- Keep the seeded chat timestamp intact instead of letting the message trigger replace it.
  -- 메시지 삽입 트리거가 시드된 채팅 타임스탬프를 대체하지 않도록 한다.
  UPDATE system_write_guards SET suppressed = 1 WHERE key = 'last_message_time';
  UPDATE system_storage_meta SET revision = 4, initialized = 1 WHERE singleton = 1;
  INSERT INTO characters
    (id, position, kind, name, image, trash_time, creation_time, modification_time, last_interaction_time)
  VALUES
    ('char-coerced', 0, 'character', 'Coerced Character', NULL, '', '2024-05-01T00:00:00.000Z', '1714521600000', 'not-a-timestamp');
  INSERT INTO chats
    (id, character_id, position, name, note, folder_id, last_message_time)
  VALUES
    ('chat-coerced', 'char-coerced', 0, 'Coerced Chat', '', NULL, 'invalid-date');
  INSERT INTO messages
    (chat_id, id, position, role, content_text, sent_time, input_tokens, output_tokens)
  VALUES
    ('chat-coerced', 'msg-coerced', 0, 'char', 'hello', '1714521600500', '', 'not-a-number');
`;

/**
 * Verifies that migrating a legacy v3 database with mismatched SQLite column
 * storage classes succeeds without `ZodError` and coerces timestamps cleanly.
 * SQLite 컬럼 타입이 어긋난 레거시 v3 데이터베이스가 `ZodError` 없이
 * 마이그레이션되고 타임스탬프가 올바르게 변환되는지 검증한다.
 */
async function verifyLegacyV3ColumnCoercion(): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), "risuai-coerced-v3-"));
  const sqliteFile = join(workDir, "legacy.sqlite3");
  try {
    const legacyDb = new DatabaseSync(sqliteFile);
    try {
      legacyDb.exec(readFileSync(LEGACY_V3_DDL_URL, "utf8"));
      legacyDb.exec(COERCED_FIXTURE_SQL);
    } finally {
      legacyDb.close();
    }

    const storage = new SqliteStorage(
      createNodeSqliteExecutor(sqliteFile),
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
      expect(character).toEqual({
        name: "Coerced Character",
        creation_date: Date.parse("2024-05-01T00:00:00.000Z"),
        modification_date: 1714521600000,
        trashTime: undefined,
        lastInteraction: undefined,
      });

      const chat = await storage.chat.read("chat-coerced", "lastDate");
      expect(chat.lastDate).toBe(1714521600500);

      const messageIds = await storage.message.list("chat-coerced");
      expect(messageIds).toHaveLength(1);
      const messages = await storage.message.readMany(messageIds, [
        "data",
        "time",
      ]);
      expect(messages[0]?.data).toBe("hello");
      expect(messages[0]?.time).toBe(1714521600500);
    } finally {
      await storage.close();
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

describe("SQLite legacy migration scalar coercion (real SQLite)", () => {
  test(
    "coerces legacy v3 dynamically-typed SQLite columns without ZodError",
    verifyLegacyV3ColumnCoercion,
  );
});
