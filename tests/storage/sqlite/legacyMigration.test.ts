// @vitest-environment node

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { illustrationSchema } from "../../../shared/protocol/src/illustration.ts";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { encodeUtf16LeBase64 } from "../../../drivers/sqlite/kysely/binaryEncoding.ts";
import {
  EXTENSION_NODE_PAGE_SIZE,
  ExtensionNodeStreamBuilder,
  type ExtensionNodeRow,
} from "../../../drivers/sqlite/migration/extensionNodes.ts";
import { SQLITE_SCHEMA_SQL } from "../../../drivers/sqlite/schemaSql.ts";
import {
  SqliteStorage,
  type SqliteMigrationProgress,
} from "../../../drivers/sqlite/storage.ts";

/**
 * Loads the historical `sqlite-relational-v1` DDL from the static fixture file
 * so migration tests work even in shallow CI clones without git history.
 * 얕은 CI 클론에서도 마이그레이션 테스트가 동작하도록 정적 픽스처 파일에서
 * 이전 `sqlite-relational-v1` DDL을 불러온다.
 *
 * @returns Previous `sqlite-relational-v1` schema SQL. 이전 `sqlite-relational-v1` 스키마 SQL.
 */
function loadPreviousV1Schema(): string {
  return readFileSync(
    new URL("./fixtures/legacySqliteV1Schema.sql", import.meta.url),
    "utf8",
  );
}

/**
 * Loads the legacy `packages/storage-sqlite` (`relational-schema-v3`, version 3)
 * DDL from the static fixture file that caused `no such column: model` when opened
 * by `sqlite-relational-v1`.
 * `sqlite-relational-v1`이 열 때 `no such column: model`을 일으키던 레거시
 * `packages/storage-sqlite`(`relational-schema-v3`, 버전 3) DDL을 정적 픽스처 파일에서 불러온다.
 *
 * @returns Legacy v3 schema SQL. 레거시 v3 스키마 SQL.
 */
function loadLegacyV3Schema(): string {
  return readFileSync(
    new URL("./fixtures/legacyV3Schema.sql", import.meta.url),
    "utf8",
  );
}

/**
 * Seeds legacy v3 metadata, settings with extension nodes, and a bot preset.
 * 레거시 v3 메타데이터, 확장 노드가 포함된 설정, 봇 프리셋을 시드한다.
 *
 * @param db - Open SQLite database handle. 열린 SQLite 데이터베이스 핸들.
 */
function seedLegacyV3SettingsAndPreset(db: DatabaseSync): void {
  db.prepare(
    "UPDATE system_storage_meta SET revision = 7, initialized = 1 WHERE singleton = 1",
  ).run();

  db.prepare(
    "INSERT INTO system_settings (key, domain, value_type, number_value) VALUES (?, ?, ?, ?)",
  ).run("zoomsize", "root", "number", 135);
  db.prepare(
    "INSERT INTO system_settings (key, domain, value_type) VALUES (?, ?, ?)",
  ).run("globalChatVariables", "root", "object");
  db.prepare(
    `INSERT INTO setting_extension_nodes
      (setting_key, node_id, parent_node_id, node_order, object_key, value_type, text_value)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("globalChatVariables", 0, null, 0, null, "object", null);
  db.prepare(
    `INSERT INTO setting_extension_nodes
      (setting_key, node_id, parent_node_id, node_order, object_key, value_type, text_value)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("globalChatVariables", 1, 0, 0, "world", "string", "eldoria");

  db.prepare(
    `INSERT INTO bot_presets (preset_id, position, name, image, api_type, ai_model, data, content_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "preset-1",
    0,
    "Legacy Preset",
    "",
    "openai",
    "gpt-4o",
    JSON.stringify({ name: "Legacy Preset", aiModel: "gpt-4o", apiType: "openai" }),
    "a".repeat(64),
  );
}

/**
 * Seeds legacy v3 module and plugin records along with extension nodes and scripts.
 * 레거시 v3 모듈·플러그인 레코드와 확장 노드 및 스크립트를 시드한다.
 *
 * @param db - Open SQLite database handle. 열린 SQLite 데이터베이스 핸들.
 */
function seedLegacyV3ModulesAndPlugins(db: DatabaseSync): void {
  db.prepare("INSERT INTO module_records (module_id, position) VALUES (?, ?)").run(
    "mod-1",
    0,
  );
  db.prepare(
    `INSERT INTO module_extension_nodes
      (module_id, node_id, parent_node_id, node_order, object_key, value_type, text_value)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("mod-1", 0, null, 0, null, "object", null);
  db.prepare(
    `INSERT INTO module_extension_nodes
      (module_id, node_id, parent_node_id, node_order, object_key, value_type, text_value)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("mod-1", 1, 0, 0, "name", "string", "Legacy Module");

  db.prepare(
    `INSERT INTO plugin_records (plugin_id, position, name, display_name, enabled)
     VALUES (?, ?, ?, ?, ?)`,
  ).run("plug-1", 0, "legacy_plugin", "Legacy Plugin", 1);
  db.prepare(
    "INSERT INTO plugin_scripts (plugin_id, script) VALUES (?, ?)",
  ).run("plug-1", "console.log('hi');");
}

/**
 * Seeds a legacy v3 character, tag, extension node, and chat record.
 * 레거시 v3 캐릭터, 태그, 확장 노드, 채팅 레코드를 시드한다.
 *
 * @param db - Open SQLite database handle. 열린 SQLite 데이터베이스 핸들.
 */
function seedLegacyV3CharacterAndChat(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO characters (id, position, kind, name, image)
     VALUES (?, ?, ?, ?, ?)`,
  ).run("char-1", 0, "character", "Legacy Alice", "alice.png");
  db.prepare(
    "INSERT INTO character_tags (character_id, position, tag) VALUES (?, ?, ?)",
  ).run("char-1", 0, "fantasy");
  db.prepare(
    `INSERT INTO character_extension_nodes
      (character_id, node_id, parent_node_id, node_order, object_key, value_type, text_value)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("char-1", 0, null, 0, null, "object", null);
  db.prepare(
    `INSERT INTO character_extension_nodes
      (character_id, node_id, parent_node_id, node_order, object_key, value_type, text_value)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("char-1", 1, 0, 0, "desc", "string", "A brave heroine");

  db.prepare(
    `INSERT INTO chats (id, character_id, position, name, note, last_message_time)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("chat-1", "char-1", 0, "Legacy Chat", "note-text", 2000);
}

/**
 * Seeds legacy v3 messages (including NUL UTF-16LE base64 and disabled flag) and branch links.
 * NUL 포함 UTF-16LE base64 메시지와 비활성 플래그가 포함된 레거시 v3 메시지 및 브랜치 링크를 시드한다.
 *
 * @param db - Open SQLite database handle. 열린 SQLite 데이터베이스 핸들.
 */
function seedLegacyV3MessagesAndBranches(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO messages
      (chat_id, id, position, role, content_text, sender_name, sent_time, generation_model, input_tokens, output_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run("chat-1", "msg-1", 0, "char", "Hello legacy", "Alice", 1000, "gpt-4o", 12, 34);
  db.prepare(
    `INSERT INTO message_extension_nodes
      (chat_id, message_id, node_id, parent_node_id, node_order, object_key, value_type, boolean_value)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run("chat-1", "msg-1", 0, null, 0, null, "object", null);
  db.prepare(
    `INSERT INTO message_extension_nodes
      (chat_id, message_id, node_id, parent_node_id, node_order, object_key, value_type, boolean_value)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run("chat-1", "msg-1", 1, 0, 0, "disabled", "boolean", 1);

  const nulMessage = "line1\0line2";
  db.prepare(
    `INSERT INTO messages
      (chat_id, id, position, role, content_encoded, sent_time)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("chat-1", "msg-2", 1, "user", encodeUtf16LeBase64(nulMessage), 2000);

  db.prepare(
    `INSERT INTO chat_branches (chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("chat-1", "branch-root", null, null, "msg-2", "root", 1000);
  db.prepare(
    "INSERT INTO chat_active_branches (chat_id, branch_id) VALUES (?, ?)",
  ).run("chat-1", "branch-root");
  db.prepare(
    `INSERT INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
     VALUES (?, ?, ?, ?)`,
  ).run("chat-1", "msg-1", null, "branch-root");
  db.prepare(
    `INSERT INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
     VALUES (?, ?, ?, ?)`,
  ).run("chat-1", "msg-2", "msg-1", "branch-root");
}

/**
 * Seeds a legacy v3 cold archive record and its extension nodes.
 * 레거시 v3 콜드 아카이브 레코드와 확장 노드를 시드한다.
 *
 * @param db - Open SQLite database handle. 열린 SQLite 데이터베이스 핸들.
 */
function seedLegacyV3ColdArchive(db: DatabaseSync): void {
  const coldId = "11111111-1111-4111-8111-111111111111";
  db.prepare(
    "INSERT INTO cold_archives (archive_id, archive_kind) VALUES (?, ?)",
  ).run(coldId, "unknown");
  db.prepare(
    `INSERT INTO cold_extension_nodes
      (archive_id, node_id, parent_node_id, node_order, object_key, value_type, text_value)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(coldId, 0, null, 0, null, "object", null);
  db.prepare(
    `INSERT INTO cold_extension_nodes
      (archive_id, node_id, parent_node_id, node_order, object_key, value_type, text_value)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(coldId, 1, 0, 0, "summary", "string", "Archived legacy data");
}

/**
 * Seeds a realistic legacy `packages/storage-sqlite` v3 database containing
 * `system_storage_meta`, `*_extension_nodes`, `messages.generation_model`,
 * NUL-containing `content_encoded`, disabled message scope, branches, and cold storage.
 * `system_storage_meta`, `*_extension_nodes`, `messages.generation_model`,
 * NUL 포함 `content_encoded`, 비활성 메시지 범위, 브랜치, 콜드 스토리지를 포함한
 * 실제형 레거시 `packages/storage-sqlite` v3 데이터베이스를 시드한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 */
function seedLegacyV3Database(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(loadLegacyV3Schema());
    seedLegacyV3SettingsAndPreset(db);
    seedLegacyV3ModulesAndPlugins(db);
    seedLegacyV3CharacterAndChat(db);
    seedLegacyV3MessagesAndBranches(db);
    seedLegacyV3ColdArchive(db);
  } finally {
    db.close();
  }
}

/**
 * Seeds a `sqlite-relational-v1` character, tag, and chat row.
 * `sqlite-relational-v1` 캐릭터, 태그, 채팅 행을 시드한다.
 *
 * @param db - Open SQLite database handle. 열린 SQLite 데이터베이스 핸들.
 */
function seedSqliteV1CharacterAndChat(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO characters (id, position, kind, name, image, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "char-v1",
    0,
    "character",
    "V1 Hero",
    "hero.png",
    JSON.stringify({
      type: "character",
      name: "V1 Hero",
      desc: "From sqlite-relational-v1",
      tags: ["sci-fi"],
    }),
    1000,
  );
  db.prepare(
    "INSERT INTO character_tags (character_id, position, tag) VALUES (?, ?, ?)",
  ).run("char-v1", 0, "sci-fi");

  db.prepare(
    `INSERT INTO chats (id, character_id, position, name, last_message_time, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "chat-v1",
    "char-v1",
    0,
    "V1 Chat",
    1500,
    JSON.stringify({ name: "V1 Chat", note: "v1-note" }),
    1500,
  );
}

/**
 * Seeds a `sqlite-relational-v1` message and asset catalog row.
 * `sqlite-relational-v1` 메시지와 애셋 카탈로그 행을 시드한다.
 *
 * @param db - Open SQLite database handle. 열린 SQLite 데이터베이스 핸들.
 */
function seedSqliteV1MessageAndAsset(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO messages (chat_id, id, position, role, content_text, sent_time, model, input_tokens, output_tokens, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "chat-v1",
    "msg-v1-1",
    0,
    "char",
    "Hello from v1",
    1500,
    "claude-sonnet-4",
    20,
    40,
    JSON.stringify({
      role: "char",
      data: "Hello from v1",
      time: 1500,
      generationInfo: { model: "claude-sonnet-4", inputTokens: 20, outputTokens: 40 },
    }),
    1500,
  );

  db.prepare(
    `INSERT INTO asset_catalog (asset_key, size_bytes, etag, updated_at)
     VALUES (?, ?, ?, ?)`,
  ).run("assets/hero.png", 512, "etag-1", 1000);
}

/**
 * Seeds a realistic `sqlite-relational-v1` database containing `storage_meta`
 * and `data_json` tables.
 * `storage_meta`와 `data_json` 테이블을 포함한 실제형 `sqlite-relational-v1`
 * 데이터베이스를 시드한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 */
function seedSqliteV1Database(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(loadPreviousV1Schema());
    db.prepare(
      "UPDATE storage_meta SET revision = 5, initialized = 1 WHERE singleton = 1",
    ).run();
    db.prepare(
      "INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)",
    ).run("zoomsize", JSON.stringify(120), 1000);
    seedSqliteV1CharacterAndChat(db);
    seedSqliteV1MessageAndAsset(db);
  } finally {
    db.close();
  }
}

/**
 * Asserts that migrated legacy v3 entities, messages, token usage, and cold archives match expected values.
 * 마이그레이션된 레거시 v3 엔티티, 메시지, 토큰 사용량, 콜드 아카이브가 예상값과 일치하는지 검증한다.
 *
 * @param storage - Migrated SQLite storage instance. 마이그레이션된 SQLite 저장소 인스턴스.
 */
async function assertLegacyV3MigratedData(storage: SqliteStorage): Promise<void> {
  const state = await storage.getState();
  expect(state).toEqual({ revision: 7, initialized: true });
  expect(await storage.setting.get("zoomsize")).toBe(135);
  expect(await storage.setting.get("globalChatVariables")).toEqual({
    world: "eldoria",
  });

  const preset = await storage.preset.read("preset-1", "name", "aiModel");
  expect(preset).toEqual({ name: "Legacy Preset", aiModel: "gpt-4o" });

  const mod = await storage.module.read("mod-1");
  expect(mod.name).toBe("Legacy Module");

  const char = await storage.character.read("char-1", "name", "desc", "tags");
  expect(char).toEqual({
    name: "Legacy Alice",
    desc: "A brave heroine",
    tags: ["fantasy"],
  });

  const messageIds = await storage.message.list("chat-1");
  expect(messageIds).toHaveLength(2);
  const messages = await storage.message.readMany(messageIds, [
    "data",
    "disabled",
    "generationInfo",
  ]);
  expect(messages[0]?.data).toBe("Hello legacy");
  expect(messages[0]?.disabled).toBe(true);
  expect(messages[0]?.generationInfo.model).toBe("gpt-4o");
  expect(messages[1]?.data).toBe("line1\0line2");

  const usage = await storage.stats.tokenUsage();
  expect(usage).toContainEqual(
    expect.objectContaining({
      model: "gpt-4o",
      messageCount: 1,
    }),
  );

  const cold = await storage.coldStorage.get(
    "11111111-1111-4111-8111-111111111111",
  );
  expect(cold).toBe(JSON.stringify({ summary: "Archived legacy data" }));
}

/**
 * Verifies legacy v3 migration drops obsolete tables and remains idempotent when reopened.
 * 레거시 v3 마이그레이션이 구버전 테이블을 삭제하고 재오픈 시 멱등성을 유지하는지 검증한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 */
async function verifyLegacyV3Migration(dbPath: string): Promise<void> {
  const executor = createNodeSqliteExecutor(dbPath);
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();

  try {
    await assertLegacyV3MigratedData(storage);
    // Legacy tables must be dropped after migration.
    const remainingLegacy = await executor.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('system_storage_meta', 'messages', 'character_extension_nodes')",
    );
    expect(remainingLegacy).toEqual([]);
  } finally {
    await storage.close();
  }

  // Re-opening the migrated DB must be idempotent.
  const reopened = new SqliteStorage(
    createNodeSqliteExecutor(dbPath),
    "node-sqlite",
  );
  await reopened.init();
  try {
    expect(await reopened.getState()).toEqual({ revision: 7, initialized: true });
    const msgs = await reopened.message.list("chat-1");
    expect(msgs).toHaveLength(2);
  } finally {
    await reopened.close();
  }
}

/**
 * Verifies `sqlite-relational-v1` migration preserves entities/messages and drops legacy tables.
 * `sqlite-relational-v1` 마이그레이션이 엔티티·메시지를 보존하고 레거시 테이블을 삭제하는지 검증한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 */
async function verifySqliteV1Migration(dbPath: string): Promise<void> {
  const executor = createNodeSqliteExecutor(dbPath);
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();

  try {
    expect(await storage.getState()).toEqual({ revision: 5, initialized: true });
    expect(await storage.setting.get("zoomsize")).toBe(120);
    expect(await storage.character.read("char-v1", "name", "desc", "tags")).toEqual({
      name: "V1 Hero",
      desc: "From sqlite-relational-v1",
      tags: ["sci-fi"],
    });
    const messageIds = await storage.message.list("chat-v1");
    expect(messageIds).toHaveLength(1);
    const messages = await storage.message.readMany(messageIds, [
      "data",
      "generationInfo",
    ]);
    expect(messages[0]?.data).toBe("Hello from v1");
    expect(messages[0]?.generationInfo.model).toBe("claude-sonnet-4");

    const legacyTables = await executor.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('storage_meta', 'messages', 'cold_messages')",
    );
    expect(legacyTables).toEqual([]);
  } finally {
    await storage.close();
  }
}

/**
 * Simulates an interrupted migration that committed `SQLITE_SCHEMA_SQL` (and
 * optional stale rows) while legacy tables remained intact.
 * 레거시 테이블이 남아 있는 상태에서 `SQLITE_SCHEMA_SQL`(및 선택적 빈 상태 행)이
 * 먼저 커밋된 중단 마이그레이션 상태를 재현한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 * @param extraSql - Optional SQL statements writing stale rows. 잔존 행을 기록할 선택적 SQL.
 */
function simulateInterruptedMigrationState(
  dbPath: string,
  extraSql?: string,
): void {
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec(SQLITE_SCHEMA_SQL);
    raw.exec(
      "UPDATE system__storage_meta SET revision = 1, initialized = 1 WHERE singleton = 1",
    );
    if (extraSql) raw.exec(extraSql);
  } finally {
    raw.close();
  }
}

/**
 * Verifies migration progress callbacks fire across stages and mid-migration
 * failures roll back DDL without leaving `system__storage_meta` behind.
 * 마이그레이션 진행률 콜백이 각 단계에서 호출되며, 중간 실패 시
 * `system__storage_meta`를 남기지 않고 DDL까지 롤백하는지 검증한다.
 *
 * @param dir - Temporary test directory. 임시 테스트 디렉터리.
 */
async function verifyProgressAndAtomicRollback(dir: string): Promise<void> {
  const okPath = join(dir, "ok.sqlite3");
  seedSqliteV1Database(okPath);
  const events: SqliteMigrationProgress[] = [];
  const okStorage = new SqliteStorage(
    createNodeSqliteExecutor(okPath),
    "node-sqlite",
    {
      onMigrationProgress: (progress) => {
        events.push(progress);
      },
    },
  );
  await okStorage.init();
  await okStorage.close();

  const stages = new Set(events.map((event) => event.stage));
  expect(stages.has("preparing")).toBe(true);
  expect(stages.has("settings")).toBe(true);
  expect(stages.has("characters")).toBe(true);
  expect(stages.has("chats")).toBe(true);
  expect(stages.has("messages")).toBe(true);
  expect(stages.has("finalizing")).toBe(true);

  const failPath = join(dir, "fail.sqlite3");
  seedSqliteV1Database(failPath);
  const corruptRaw = new DatabaseSync(failPath);
  try {
    corruptRaw.exec("DROP TABLE settings");
    corruptRaw.exec("CREATE TABLE settings (key TEXT PRIMARY KEY)");
  } finally {
    corruptRaw.close();
  }

  const failStorage = new SqliteStorage(
    createNodeSqliteExecutor(failPath),
    "node-sqlite",
  );
  await expect(failStorage.init()).rejects.toThrow();
  await failStorage.close();

  const inspect = new DatabaseSync(failPath);
  try {
    const metaTables = inspect
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('storage_meta', 'system__storage_meta')",
      )
      .all();
    expect(metaTables).toEqual([{ name: "storage_meta" }]);
  } finally {
    inspect.close();
  }
}

describe("SQLite automatic legacy schema migrations (real SQLite files)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("migrates legacy packages/storage-sqlite v3 (generation_model) losslessly and idempotently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-migrate-v3-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "risuai-local.sqlite3");
    seedLegacyV3Database(dbPath);
    await verifyLegacyV3Migration(dbPath);
  });

  test("migrates sqlite-relational-v1 (data_json) losslessly and drops legacy tables", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-migrate-v1-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "risuai-local.sqlite3");
    seedSqliteV1Database(dbPath);
    await verifySqliteV1Migration(dbPath);
  });

  test("recovers sqlite-relational-v1 data when an interrupted migration left system__storage_meta behind", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-recover-v1-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "risuai-local.sqlite3");
    seedSqliteV1Database(dbPath);
    simulateInterruptedMigrationState(
      dbPath,
      "INSERT INTO system__settings (key, num_val) VALUES ('zoomsize', 50)",
    );
    await verifySqliteV1Migration(dbPath);
  });

  test("recovers legacy v3 data when an interrupted migration left system__storage_meta behind", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-recover-v3-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "risuai-local.sqlite3");
    seedLegacyV3Database(dbPath);
    simulateInterruptedMigrationState(dbPath);
    await verifyLegacyV3Migration(dbPath);
  });

  test("emits migration progress updates across stages and rolls back DDL on failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-progress-rollback-"));
    tempDirs.push(dir);
    await verifyProgressAndAtomicRollback(dir);
  });
});

/**
 * Seeds a large numeric legacy v3 setting plus an edge-case setting with
 * `undefined` and sparse `node_order` nodes.
 * 대형 숫자형 레거시 v3 설정과 `undefined`·희소 `node_order` 노드가 포함된
 * 엣지 케이스 설정을 시드한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 * @param expectedArray - Numeric array values to seed. 시드할 숫자 배열 값.
 */
function seedLargeAndEdgeLegacySettings(
  dbPath: string,
  expectedArray: readonly number[],
): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(loadLegacyV3Schema());
    db.exec("BEGIN");
    db.prepare(
      "INSERT INTO system_settings (key, domain, value_type) VALUES (?, ?, ?)",
    ).run("largeNumbers", "root", "array");
    const insertNode = db.prepare(
      `INSERT INTO setting_extension_nodes
        (setting_key, node_id, parent_node_id, node_order, object_key, value_type, number_value)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    insertNode.run("largeNumbers", 0, null, 0, null, "array", null);
    for (let i = 0; i < expectedArray.length; i++) {
      insertNode.run("largeNumbers", i + 1, 0, i, null, "number", expectedArray[i]);
    }
    db.prepare(
      "INSERT INTO system_settings (key, domain, value_type) VALUES (?, ?, ?)",
    ).run("edgeSetting", "root", "object");
    insertNode.run("edgeSetting", 0, null, 0, null, "object", null);
    insertNode.run("edgeSetting", 1, 0, 0, "skipMe", "undefined", null);
    insertNode.run("edgeSetting", 2, 0, 1, "list", "array", null);
    insertNode.run("edgeSetting", 3, 2, 10, null, "number", 2);
    insertNode.run("edgeSetting", 4, 2, 2, null, "number", 1);
    insertNode.run("edgeSetting", 5, 2, 5, null, "undefined", null);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

/**
 * Seeds extension nodes with one illustration whose `imageIds` list exceeds `EXTENSION_NODE_PAGE_SIZE`.
 * `imageIds` 목록이 `EXTENSION_NODE_PAGE_SIZE`를 초과하는 일러스트레이션 확장 노드를 시드한다.
 *
 * @param insertMsgNode - Prepared insert statement. 준비된 삽입 문장.
 * @param msgId - Target message ID. 대상 메시지 ID.
 * @param count - Number of illustration image IDs to insert. 삽입할 일러스트레이션 이미지 ID 수.
 */
function seedBigMessageNodes(
  insertMsgNode: ReturnType<DatabaseSync["prepare"]>,
  msgId: string,
  count: number,
): void {
  insertMsgNode.run("chat-big", msgId, 0, null, 0, null, "object", null, null, null);
  insertMsgNode.run("chat-big", msgId, 1, 0, 0, "illustrations", "array", null, null, null);
  insertMsgNode.run("chat-big", msgId, 2, 1, 0, null, "object", null, null, null);
  insertMsgNode.run("chat-big", msgId, 3, 2, 0, "id", "string", "ill-0", null, null);
  insertMsgNode.run("chat-big", msgId, 4, 2, 1, "token", "string", "token-0", null, null);
  insertMsgNode.run("chat-big", msgId, 5, 2, 2, "status", "string", "complete", null, null);
  insertMsgNode.run("chat-big", msgId, 6, 2, 3, "version", "number", null, 1, null);
  insertMsgNode.run("chat-big", msgId, 7, 2, 4, "sourceHash", "string", "hash-0", null, null);
  insertMsgNode.run("chat-big", msgId, 8, 2, 5, "executor", "string", "app", null, null);
  insertMsgNode.run("chat-big", msgId, 9, 2, 6, "runId", "string", "run-0", null, null);
  insertMsgNode.run("chat-big", msgId, 10, 2, 7, "imageIds", "array", null, null, null);
  for (let i = 0; i < count; i++) {
    insertMsgNode.run("chat-big", msgId, i + 11, 10, i, null, "string", `image-${i}`, null, null);
  }
}

/**
 * Seeds a legacy v3 chat with multi-page `chat_extension_nodes` and multi-page
 * messages (including a large-node message and small-node messages).
 * 다중 페이지 `chat_extension_nodes`와 다중 페이지 메시지(대형 노드 메시지 및
 * 소규모 노드 메시지 포함)를 가진 레거시 v3 채팅을 시드한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 * @param chatNodeCount - Number of `lastSelectedSummaries` nodes. `lastSelectedSummaries` 노드 수.
 * @param messageCount - Total messages to seed. 시드할 총 메시지 수.
 * @param bigMessageNodeCount - Node count for message index 30. 30번 메시지의 노드 수.
 */
function seedLargeChatAndMessagesV3(
  dbPath: string,
  chatNodeCount: number,
  messageCount: number,
  bigMessageNodeCount: number,
): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(loadLegacyV3Schema());
    db.exec("BEGIN");
    db.prepare(
      "INSERT INTO characters (id, position, kind, name) VALUES (?, ?, ?, ?)",
    ).run("char-big", 0, "character", "Big Char");
    db.prepare(
      "INSERT INTO chats (id, character_id, position, name, note) VALUES (?, ?, ?, ?, ?)",
    ).run("chat-big", "char-big", 0, "Big Chat", "note");

    const insertChatNode = db.prepare(
      `INSERT INTO chat_extension_nodes
        (chat_id, node_id, parent_node_id, node_order, object_key, value_type, number_value)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    insertChatNode.run("chat-big", 0, null, 0, null, "object", null);
    insertChatNode.run("chat-big", 1, 0, 0, "hypaV3Data", "object", null);
    insertChatNode.run("chat-big", 2, 1, 0, "summaries", "array", null);
    insertChatNode.run("chat-big", 3, 1, 1, "lastSelectedSummaries", "array", null);
    for (let i = 0; i < chatNodeCount; i++) {
      insertChatNode.run("chat-big", i + 4, 3, i, null, "number", i);
    }

    const insertMsg = db.prepare(
      `INSERT INTO messages (chat_id, id, position, role, content_text, sent_time)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const insertMsgNode = db.prepare(
      `INSERT INTO message_extension_nodes
        (chat_id, message_id, node_id, parent_node_id, node_order, object_key, value_type, text_value, number_value, boolean_value)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let m = 0; m < messageCount; m++) {
      const msgId = `m-${String(m).padStart(3, "0")}`;
      insertMsg.run("chat-big", msgId, m, m % 2 === 0 ? "user" : "char", `msg-${m}`, 1000 + m);
      if (m === 30) {
        seedBigMessageNodes(insertMsgNode, msgId, bigMessageNodeCount);
      } else if (m % 3 === 0) {
        insertMsgNode.run("chat-big", msgId, 0, null, 0, null, "object", null, null, null);
        insertMsgNode.run("chat-big", msgId, 1, 0, 0, "disabled", "boolean", null, null, 1);
      }
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

/**
 * Verifies the migrated large chat and multi-page legacy v3 messages.
 * 마이그레이션된 대형 채팅과 다중 페이지 레거시 v3 메시지를 검증한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 * @param chatNodeCount - Expected `lastSelectedSummaries` length. 기대하는 `lastSelectedSummaries` 길이.
 * @param messageCount - Expected message count. 기대하는 메시지 수.
 * @param bigMessageNodeCount - Expected `imageIds` length on message 30. 30번 메시지의 기대 `imageIds` 길이.
 */
async function assertLargeChatAndMessagesV3(
  dbPath: string,
  chatNodeCount: number,
  messageCount: number,
  bigMessageNodeCount: number,
): Promise<void> {
  const executor = createNodeSqliteExecutor(dbPath);
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  try {
    const chat = await storage.chat.read("chat-big", "hypaV3Data");
    const selected = chat.hypaV3Data?.lastSelectedSummaries ?? [];
    expect(selected).toHaveLength(chatNodeCount);
    expect(selected[0]).toBe(0);
    expect(selected[chatNodeCount - 1]).toBe(chatNodeCount - 1);

    const messageIds = await storage.message.list("chat-big");
    expect(messageIds).toHaveLength(messageCount);
    const messages = await storage.message.readMany(messageIds, [
      "data",
      "disabled",
    ]);
    expect(messages[0]?.data).toBe("msg-0");
    expect(messages[0]?.disabled).toBe(true);
    expect(messages[30]?.data).toBe("msg-30");
    expect(messages[messageCount - 1]?.data).toBe(`msg-${messageCount - 1}`);

    const attrRows = await executor.query(
      "SELECT value FROM chat__message_attributes WHERE chat_id = ? AND message_id = ? AND key = ?",
      ["chat-big", "m-030", "illustrations"],
    );
    expect(attrRows).toHaveLength(1);
    const rawValue = attrRows[0]?.value;
    const decodedValue =
      typeof rawValue === "string" ? JSON.parse(rawValue) : rawValue;
    const illustrations = z.array(illustrationSchema).parse(decodedValue);
    expect(illustrations).toHaveLength(1);
    expect(illustrations[0]?.imageIds).toHaveLength(bigMessageNodeCount);
  } finally {
    await storage.close();
  }
}

/**
 * Seeds a multi-page `sqlite-relational-v1` database covering catalog,
 * plugin custom storage, cold archives, and messages.
 * 카탈로그·플러그인 커스텀 저장소·콜드 아카이브·메시지를 포함하는
 * 다중 페이지 `sqlite-relational-v1` 데이터베이스를 시드한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 * @param messageCount - Number of messages to seed. 시드할 메시지 수.
 */
function seedMultiPageSqliteV1(dbPath: string, messageCount: number): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(loadPreviousV1Schema());
    db.exec("BEGIN");
    db.prepare("UPDATE storage_meta SET revision = 9, initialized = 1 WHERE singleton = 1").run();
    db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)").run(
      "zoomsize",
      JSON.stringify(110),
      1000,
    );
    db.prepare("INSERT INTO modules (module_id, position, name, data_json, updated_at) VALUES (?, ?, ?, ?, ?)").run(
      "mod-v1",
      0,
      "V1 Module",
      JSON.stringify({ name: "V1 Module", description: "desc" }),
      1000,
    );
    db.prepare(
      "INSERT INTO plugins (plugin_id, position, name, enabled, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run("plug-v1", 0, "v1_plug", 1, JSON.stringify({ arguments: {} }), 1000);
    db.prepare("INSERT INTO plugin_scripts (plugin_id, script, updated_at) VALUES (?, ?, ?)").run(
      "plug-v1",
      "export const ok = true;",
      1000,
    );
    db.prepare("INSERT INTO plugin_custom_storage (key, value_json, updated_at) VALUES (?, ?, ?)").run(
      "k1",
      JSON.stringify({ hello: "world" }),
      1000,
    );
    db.prepare("INSERT INTO cold_archives (id, payload_json, updated_at) VALUES (?, ?, ?)").run(
      "22222222-2222-4222-8222-222222222222",
      JSON.stringify({ archived: true }),
      1000,
    );
    seedSqliteV1CharacterAndChat(db);
    const insertMsg = db.prepare(
      `INSERT INTO messages (chat_id, id, position, role, content_text, sent_time, data_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < messageCount; i++) {
      insertMsg.run(
        "chat-v1",
        `mv1-${String(i).padStart(3, "0")}`,
        i,
        i % 2 === 0 ? "user" : "char",
        `v1-msg-${i}`,
        2000 + i,
        JSON.stringify({ role: i % 2 === 0 ? "user" : "char", data: `v1-msg-${i}`, time: 2000 + i }),
        2000 + i,
      );
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

/**
 * Asserts `ExtensionNodeStreamBuilder` behavior for out-of-order rows, sparse
 * `node_order`, depth limits, and cycle detection.
 * 순서가 어긋난 행·희소 `node_order`·깊이 제한·순환 탐지에 대한
 * `ExtensionNodeStreamBuilder` 동작을 검증한다.
 */
function assertStreamBuilderBehavior(): void {
  const baseRow = {
    object_key: null,
    object_key_encoded: null,
    text_value: null,
    encoded_text_value: null,
    number_value: null,
    boolean_value: null,
  } satisfies Omit<ExtensionNodeRow, "node_id" | "parent_node_id" | "node_order" | "value_type">;

  const builder = new ExtensionNodeStreamBuilder();
  builder.push({ ...baseRow, node_id: 3, parent_node_id: 1, node_order: 5, value_type: "string", text_value: "b" });
  builder.push({ ...baseRow, node_id: 2, parent_node_id: 1, node_order: 1, value_type: "string", text_value: "a" });
  builder.push({ ...baseRow, node_id: 1, parent_node_id: 0, node_order: 0, object_key: "items", value_type: "array" });
  builder.push({ ...baseRow, node_id: 0, parent_node_id: null, node_order: 0, value_type: "object" });
  expect(builder.finish()).toEqual({ items: ["a", "b"] });

  const deep = new ExtensionNodeStreamBuilder(2);
  deep.push({ ...baseRow, node_id: 0, parent_node_id: null, node_order: 0, value_type: "object" });
  deep.push({ ...baseRow, node_id: 1, parent_node_id: 0, node_order: 0, object_key: "a", value_type: "object" });
  deep.push({ ...baseRow, node_id: 2, parent_node_id: 1, node_order: 0, object_key: "b", value_type: "object" });
  expect(() =>
    deep.push({ ...baseRow, node_id: 3, parent_node_id: 2, node_order: 0, object_key: "c", value_type: "string", text_value: "x" }),
  ).toThrow(RangeError);

  const cyclic = new ExtensionNodeStreamBuilder();
  cyclic.push({ ...baseRow, node_id: 1, parent_node_id: 2, node_order: 0, object_key: "a", value_type: "object" });
  cyclic.push({ ...baseRow, node_id: 2, parent_node_id: 1, node_order: 0, object_key: "b", value_type: "object" });
  expect(() => cyclic.finish()).toThrow(/Cycle detected/);
}

/**
 * Verifies a migrated multi-page `sqlite-relational-v1` database.
 * 마이그레이션된 다중 페이지 `sqlite-relational-v1` 데이터베이스를 검증한다.
 *
 * @param dbPath - SQLite file path. SQLite 파일 경로.
 * @param messageCount - Expected message count. 기대하는 메시지 수.
 */
async function assertMultiPageSqliteV1(
  dbPath: string,
  messageCount: number,
): Promise<void> {
  const storage = new SqliteStorage(createNodeSqliteExecutor(dbPath), "node-sqlite");
  await storage.init();
  try {
    expect(await storage.setting.get("zoomsize")).toBe(110);
    expect((await storage.module.read("mod-v1")).name).toBe("V1 Module");
    expect(await storage.pluginCustomStorage.get("k1")).toBe(
      JSON.stringify({ hello: "world" }),
    );
    expect(
      await storage.coldStorage.get("22222222-2222-4222-8222-222222222222"),
    ).toBe(JSON.stringify({ archived: true }));
    const messageIds = await storage.message.list("chat-v1");
    expect(messageIds).toHaveLength(messageCount);
    const messages = await storage.message.readMany(messageIds, ["data"]);
    expect(messages[0]?.data).toBe("v1-msg-0");
    expect(messages[messageCount - 1]?.data).toBe(`v1-msg-${messageCount - 1}`);
  } finally {
    await storage.close();
  }
}

describe("SQLite streaming extension nodes and keyset pagination", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("migrates large legacy v3 setting via direct SQL and falls back for undefined/sparse nodes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-large-setting-v3-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "risuai-local.sqlite3");
    const expectedArray = Array.from({ length: 5200 }, (_, i) => i * 0.25);
    seedLargeAndEdgeLegacySettings(dbPath, expectedArray);

    const storage = new SqliteStorage(createNodeSqliteExecutor(dbPath), "node-sqlite");
    await storage.init();
    try {
      expect(await storage.setting.get("largeNumbers")).toEqual(expectedArray);
      expect(await storage.setting.get("edgeSetting")).toEqual({ list: [1, null, 2] });
    } finally {
      await storage.close();
    }
  });

  test("streams large chat_extension_nodes and multi-page legacy v3 messages accurately", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-large-chat-v3-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "risuai-local.sqlite3");
    const chatNodeCount = EXTENSION_NODE_PAGE_SIZE * 3 + 500;
    const messageCount = 62;
    const bigMessageNodeCount = EXTENSION_NODE_PAGE_SIZE + 120;
    seedLargeChatAndMessagesV3(dbPath, chatNodeCount, messageCount, bigMessageNodeCount);
    await assertLargeChatAndMessagesV3(dbPath, chatNodeCount, messageCount, bigMessageNodeCount);
  });

  test("ExtensionNodeStreamBuilder handles out-of-order rows, sparse order, depth limit, and cycles", () => {
    assertStreamBuilderBehavior();
  });

  test("migrates multi-page sqlite-relational-v1 messages and auxiliary tables via keyset pagination", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-multipage-v1-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "risuai-local.sqlite3");
    seedMultiPageSqliteV1(dbPath, 62);
    await assertMultiPageSqliteV1(dbPath, 62);
  });
});
