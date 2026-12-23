-- TODO Files requiring code review
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS storage_meta (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  schema_version INTEGER NOT NULL DEFAULT 4,
  schema_layout TEXT NOT NULL DEFAULT 'sqlite-relational-v1',
  revision INTEGER NOT NULL DEFAULT 0,
  initialized INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO storage_meta (singleton, schema_version, schema_layout, revision, initialized, updated_at)
VALUES (1, 4, 'sqlite-relational-v1', 0, 0, 0);

CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  storage_revision INTEGER,
  database_initialized INTEGER,
  scope TEXT NOT NULL CHECK (scope IN ('database', 'cold-storage', 'restore')),
  action TEXT NOT NULL,
  restored_from_revision INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  revision_id INTEGER NOT NULL REFERENCES revisions(id) ON DELETE CASCADE,
  table_name TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  before_row TEXT,
  after_row TEXT,
  recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_log_revision
  ON audit_log (revision_id, sequence);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_custom_storage (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_presets (
  preset_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  api_type TEXT NOT NULL DEFAULT '',
  ai_model TEXT NOT NULL DEFAULT '',
  data_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bot_presets_position
  ON bot_presets (position, preset_id);

CREATE TABLE IF NOT EXISTS modules (
  module_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_modules_position
  ON modules (position, module_id);

CREATE TABLE IF NOT EXISTS plugins (
  plugin_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT,
  api_version TEXT,
  plugin_version TEXT,
  update_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_plugins_enabled_position
  ON plugins (enabled, position);

CREATE TABLE IF NOT EXISTS plugin_scripts (
  plugin_id TEXT PRIMARY KEY REFERENCES plugins(plugin_id) ON DELETE CASCADE,
  script TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS global_author_notes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS global_author_note_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  allow_script_write INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO global_author_notes (id, name, content, content_hash, updated_at)
VALUES ('__none__', '', '', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 0);

INSERT OR IGNORE INTO global_author_note_settings (singleton, allow_script_write, updated_at)
VALUES (1, 0, 0);

CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('character', 'group')),
  name TEXT NOT NULL DEFAULT '',
  image TEXT,
  last_interaction_time INTEGER,
  trash_time INTEGER,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_characters_position
  ON characters (position, id);

CREATE INDEX IF NOT EXISTS idx_characters_name
  ON characters (LOWER(name));

CREATE TABLE IF NOT EXISTS character_tags (
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (character_id, position)
);

CREATE INDEX IF NOT EXISTS idx_character_tags_tag
  ON character_tags (LOWER(tag));

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  folder_id TEXT,
  last_message_time INTEGER,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chats_character_position
  ON chats (character_id, position, id);

CREATE INDEX IF NOT EXISTS idx_chats_last_message_time
  ON chats (last_message_time DESC);

CREATE TABLE IF NOT EXISTS messages (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'char')),
  content_text TEXT,
  sent_time INTEGER,
  sender_name TEXT,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, id)
);

CREATE INDEX IF NOT EXISTS idx_messages_chat_position
  ON messages (chat_id, position, id);

CREATE INDEX IF NOT EXISTS idx_messages_model
  ON messages (model);

CREATE TABLE IF NOT EXISTS chat_branches (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  parent_branch_id TEXT,
  fork_message_id TEXT,
  head_message_id TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('root', 'manual', 'reroll')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, id)
);

CREATE INDEX IF NOT EXISTS idx_chat_branches_chat
  ON chat_branches (chat_id, created_at, id);

CREATE TABLE IF NOT EXISTS chat_active_branches (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS message_branch_links (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  parent_message_id TEXT,
  origin_branch_id TEXT NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_message_branch_links_parent
  ON message_branch_links (chat_id, parent_message_id);

CREATE TABLE IF NOT EXISTS cold_archives (
  id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cold_messages (
  archive_id TEXT NOT NULL REFERENCES cold_archives(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  message_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'char')),
  content_text TEXT,
  sent_time INTEGER,
  sender_name TEXT,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  PRIMARY KEY (archive_id, position)
);

CREATE INDEX IF NOT EXISTS idx_cold_messages_model
  ON cold_messages (model);

-- SQL index of the external blob store. It mirrors `system.asset_catalog` in
-- the PostgreSQL schema so the ISqlStorage.assetCatalog contract behaves the
-- same on every backend.
-- 외부 블롭 저장소의 SQL 색인입니다. 모든 백엔드에서 동일한 동작을 보장하도록
-- PostgreSQL 스키마의 `system.asset_catalog`와 같은 모양을 유지합니다.
CREATE TABLE IF NOT EXISTS asset_catalog (
  asset_key TEXT PRIMARY KEY,
  size_bytes INTEGER,
  etag TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_asset_catalog_updated
  ON asset_catalog (updated_at DESC);

CREATE TABLE IF NOT EXISTS asset_catalog_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  initialized INTEGER NOT NULL DEFAULT 0,
  source_id TEXT,
  synced_at INTEGER
);

INSERT OR IGNORE INTO asset_catalog_state (singleton, initialized, source_id, synced_at)
VALUES (1, 0, NULL, NULL);

-- Restore queue. See the PostgreSQL schema for the rationale: portable backup
-- records are staged so applying never holds the whole backup in memory.
-- 복원 큐입니다. 자세한 이유는 PostgreSQL 스키마와 같습니다. 포터블 백업 레코드를
-- 스테이징하여 적용 단계가 백업 전체를 메모리에 들지 않게 합니다.
CREATE TABLE IF NOT EXISTS restore_queue (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  source_revision INTEGER NOT NULL DEFAULT 0,
  total_records INTEGER NOT NULL DEFAULT 0,
  appended_records INTEGER NOT NULL DEFAULT 0,
  declared_at INTEGER
);

CREATE TABLE IF NOT EXISTS restore_records (
  sequence_no INTEGER PRIMARY KEY AUTOINCREMENT,
  payload TEXT NOT NULL
);
