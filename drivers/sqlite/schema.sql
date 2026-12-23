-- Auto-generated from drivers/postgres/schema.sql (relational-schema-v3, schema_version = 4).
-- Do not diverge table/column names from drivers/postgres/schema.sql.
PRAGMA foreign_keys = ON;

-- SQLite runtime control tables (equivalent to PostgreSQL session settings & write guards).
CREATE TABLE IF NOT EXISTS system__write_guards (
  key TEXT PRIMARY KEY,
  suppressed INTEGER NOT NULL DEFAULT 0 CHECK (suppressed IN (0, 1))
);
INSERT OR IGNORE INTO system__write_guards (key, suppressed) VALUES ('last_message_time', 0);
CREATE TABLE IF NOT EXISTS system__audit_context (
  singleton INTEGER PRIMARY KEY DEFAULT 1 CHECK (singleton = 1),
  revision_id INTEGER
);
INSERT OR IGNORE INTO system__audit_context (singleton, revision_id) VALUES (1, NULL);

CREATE TABLE IF NOT EXISTS system__storage_meta (
  singleton INTEGER PRIMARY KEY DEFAULT 1 CHECK (singleton = 1),
  schema_version INTEGER NOT NULL DEFAULT 4,
  schema_layout TEXT NOT NULL DEFAULT 'relational-schema-v3',
  revision INTEGER NOT NULL DEFAULT 0,
  initialized INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__asset_catalog_state (
  singleton INTEGER PRIMARY KEY DEFAULT 1 CHECK (singleton = 1),
  initialized INTEGER NOT NULL DEFAULT 0,
  source_id TEXT,
  synced_at TEXT
);
CREATE TABLE IF NOT EXISTS system__asset_catalog (
  asset_key TEXT PRIMARY KEY,
  size_bytes INTEGER,
  etag TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  storage_revision INTEGER,
  database_initialized INTEGER,
  scope TEXT NOT NULL CHECK (scope IN ('database', 'cold-storage', 'restore')),
  action TEXT NOT NULL,
  restored_from_revision INTEGER REFERENCES system__revisions(id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__audit_log (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  revision_id INTEGER NOT NULL REFERENCES system__revisions(id) ON DELETE CASCADE,
  table_name TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  before_row TEXT,
  after_row TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__settings (
  key TEXT PRIMARY KEY,
  text_val TEXT,
  num_val REAL,
  bool_val INTEGER,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__setting_values (
  setting_key TEXT NOT NULL REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  node_id INTEGER NOT NULL,
  parent_node_id INTEGER,
  member_key TEXT,
  encoded_member_key TEXT,
  position INTEGER CHECK (position >= 0),
  value_type TEXT NOT NULL CHECK (value_type IN ('null','text','encoded-text','number','boolean','array','object')),
  text_value TEXT,
  encoded_text_value TEXT,
  number_value REAL,
  boolean_value INTEGER,
  PRIMARY KEY (setting_key, node_id),
  FOREIGN KEY (setting_key, parent_node_id) REFERENCES system__setting_values(setting_key, node_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CHECK (node_id = 0 OR parent_node_id IS NOT NULL),
  CHECK (member_key IS NULL OR encoded_member_key IS NULL),
  CHECK (text_value IS NULL OR encoded_text_value IS NULL)
);
CREATE TABLE IF NOT EXISTS system__module_records (
  module_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__module_values (
  module_id TEXT NOT NULL REFERENCES system__module_records(module_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  node_id INTEGER NOT NULL,
  parent_node_id INTEGER,
  member_key TEXT,
  encoded_member_key TEXT,
  position INTEGER CHECK (position >= 0),
  value_type TEXT NOT NULL CHECK (value_type IN ('null','text','encoded-text','number','boolean','array','object')),
  text_value TEXT,
  encoded_text_value TEXT,
  number_value REAL,
  boolean_value INTEGER,
  PRIMARY KEY (module_id, node_id),
  FOREIGN KEY (module_id, parent_node_id) REFERENCES system__module_values(module_id, node_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CHECK (node_id = 0 OR parent_node_id IS NOT NULL),
  CHECK (member_key IS NULL OR encoded_member_key IS NULL),
  CHECK (text_value IS NULL OR encoded_text_value IS NULL)
);
CREATE TABLE IF NOT EXISTS system__plugin_records (
  plugin_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
  name TEXT NOT NULL UNIQUE,
  display_name TEXT,
  api_version TEXT,
  plugin_version TEXT,
  update_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__plugin_scripts (
  plugin_id TEXT PRIMARY KEY REFERENCES system__plugin_records(plugin_id) ON DELETE CASCADE,
  script TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__plugin_values (
  plugin_id TEXT NOT NULL REFERENCES system__plugin_records(plugin_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  node_id INTEGER NOT NULL,
  parent_node_id INTEGER,
  member_key TEXT,
  encoded_member_key TEXT,
  position INTEGER CHECK (position >= 0),
  value_type TEXT NOT NULL CHECK (value_type IN ('null','text','encoded-text','number','boolean','array','object')),
  text_value TEXT,
  encoded_text_value TEXT,
  number_value REAL,
  boolean_value INTEGER,
  PRIMARY KEY (plugin_id, node_id),
  FOREIGN KEY (plugin_id, parent_node_id) REFERENCES system__plugin_values(plugin_id, node_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CHECK (node_id = 0 OR parent_node_id IS NOT NULL),
  CHECK (member_key IS NULL OR encoded_member_key IS NULL),
  CHECK (text_value IS NULL OR encoded_text_value IS NULL)
);
CREATE TABLE IF NOT EXISTS system__plugin_custom_storage (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__bot_presets (
  preset_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
  name TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  api_type TEXT NOT NULL DEFAULT '',
  ai_model TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__personas (
  setting_key TEXT NOT NULL DEFAULT 'personas' CHECK (setting_key = 'personas'),
  position INTEGER NOT NULL CHECK (position >= 0),
  persona_id TEXT,
  name TEXT,
  prompt TEXT,
  icon TEXT,
  large_portrait INTEGER,
  note TEXT,
  embedded_module_id TEXT,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__modules (
  setting_key TEXT NOT NULL DEFAULT 'modules' CHECK (setting_key = 'modules'),
  position INTEGER NOT NULL CHECK (position >= 0),
  module_id TEXT,
  name TEXT,
  description TEXT,
  cjs TEXT,
  low_level_access INTEGER,
  hide_icon INTEGER,
  background_embedding TEXT,
  namespace TEXT,
  custom_toggle TEXT,
  mcp_url TEXT,
  icon TEXT,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__plugins (
  setting_key TEXT NOT NULL CHECK (setting_key IN ('plugins', 'pluginV2')),
  position INTEGER NOT NULL CHECK (position >= 0),
  name TEXT,
  display_name TEXT,
  script TEXT,
  api_version TEXT,
  plugin_version TEXT,
  update_url TEXT,
  enabled INTEGER,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__global_lorebooks (
  setting_key TEXT NOT NULL DEFAULT 'loreBook' CHECK (setting_key = 'loreBook'),
  position INTEGER NOT NULL CHECK (position >= 0),
  name TEXT,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__global_lore_entries (
  setting_key TEXT NOT NULL DEFAULT 'loreBook' CHECK (setting_key = 'loreBook'),
  book_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  lore_id TEXT,
  primary_key TEXT,
  secondary_key TEXT,
  insert_order INTEGER,
  comment TEXT,
  content TEXT,
  mode TEXT,
  always_active INTEGER,
  selective INTEGER,
  case_sensitive INTEGER,
  activation_percent REAL,
  use_regex INTEGER,
  book_version INTEGER,
  folder TEXT,
  cache_key TEXT,
  PRIMARY KEY (setting_key, book_position, position),
  FOREIGN KEY (setting_key, book_position) REFERENCES system__global_lorebooks(setting_key, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__global_lore_cache_items (
  setting_key TEXT NOT NULL DEFAULT 'loreBook' CHECK (setting_key = 'loreBook'),
  book_position INTEGER NOT NULL,
  lore_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  value TEXT NOT NULL,
  PRIMARY KEY (setting_key, book_position, lore_position, position),
  FOREIGN KEY (setting_key, book_position, lore_position) REFERENCES system__global_lore_entries(setting_key, book_position, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__translator_presets (
  setting_key TEXT NOT NULL DEFAULT 'translatorPresets' CHECK (setting_key = 'translatorPresets'),
  position INTEGER NOT NULL CHECK (position >= 0),
  name TEXT,
  prompt TEXT,
  max_response INTEGER,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__hotkeys (
  setting_key TEXT NOT NULL DEFAULT 'hotkeys' CHECK (setting_key = 'hotkeys'),
  position INTEGER NOT NULL CHECK (position >= 0),
  key TEXT,
  control INTEGER,
  shift INTEGER,
  alt INTEGER,
  action TEXT,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__custom_models (
  setting_key TEXT NOT NULL DEFAULT 'customModels' CHECK (setting_key = 'customModels'),
  position INTEGER NOT NULL CHECK (position >= 0),
  id TEXT,
  internal_id TEXT,
  url TEXT,
  format INTEGER,
  tokenizer INTEGER,
  api_key TEXT,
  name TEXT,
  params TEXT,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__custom_model_flags (
  setting_key TEXT NOT NULL DEFAULT 'customModels' CHECK (setting_key = 'customModels'),
  model_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  flag INTEGER NOT NULL,
  PRIMARY KEY (setting_key, model_position, position),
  FOREIGN KEY (setting_key, model_position) REFERENCES system__custom_models(setting_key, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__loadouts (
  setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
  position INTEGER NOT NULL CHECK (position >= 0),
  id TEXT,
  name TEXT,
  last_used INTEGER,
  favorite INTEGER,
  preset_name TEXT,
  persona_id TEXT,
  icons_present INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__loadout_character_refs (
  setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
  loadout_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  character_id TEXT NOT NULL,
  PRIMARY KEY (setting_key, loadout_position, position),
  FOREIGN KEY (setting_key, loadout_position) REFERENCES system__loadouts(setting_key, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__loadout_module_refs (
  setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
  loadout_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  module_id TEXT NOT NULL,
  PRIMARY KEY (setting_key, loadout_position, position),
  FOREIGN KEY (setting_key, loadout_position) REFERENCES system__loadouts(setting_key, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__loadout_variables (
  setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
  loadout_position INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (setting_key, loadout_position, key),
  FOREIGN KEY (setting_key, loadout_position) REFERENCES system__loadouts(setting_key, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__loadout_icons (
  setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
  loadout_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  asset_id TEXT NOT NULL,
  PRIMARY KEY (setting_key, loadout_position, position),
  FOREIGN KEY (setting_key, loadout_position) REFERENCES system__loadouts(setting_key, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__custom_sidebar_items (
  setting_key TEXT NOT NULL DEFAULT 'customSidebarItems' CHECK (setting_key = 'customSidebarItems'),
  position INTEGER NOT NULL CHECK (position >= 0),
  id TEXT,
  item_type TEXT,
  subtype TEXT,
  label TEXT,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__ordered_text_settings (
  setting_key TEXT NOT NULL CHECK (setting_key IN ( 'formatingOrder', 'localStopStrings', 'enabledModules', 'banCharacterset', 'modelTools' )),
  position INTEGER NOT NULL CHECK (position >= 0),
  value TEXT NOT NULL,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__ordered_number_settings (
  setting_key TEXT NOT NULL CHECK (setting_key = 'customFlags'),
  position INTEGER NOT NULL CHECK (position >= 0),
  value REAL NOT NULL,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__string_map_settings (
  setting_key TEXT NOT NULL CHECK (setting_key IN ( 'globalChatVariables', 'OaiCompAPIKeys', 'seperateModels' )),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (setting_key, key),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__bias_entries (
  setting_key TEXT NOT NULL DEFAULT 'bias' CHECK (setting_key = 'bias'),
  position INTEGER NOT NULL CHECK (position >= 0),
  phrase TEXT NOT NULL,
  bias REAL NOT NULL,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__additional_parameters (
  setting_key TEXT NOT NULL DEFAULT 'additionalParams' CHECK (setting_key = 'additionalParams'),
  position INTEGER NOT NULL CHECK (position >= 0),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (setting_key, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__fallback_models (
  setting_key TEXT NOT NULL DEFAULT 'fallbackModels' CHECK (setting_key = 'fallbackModels'),
  category TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  model TEXT NOT NULL,
  PRIMARY KEY (setting_key, category, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS system__openrouter_provider_rules (
  setting_key TEXT NOT NULL DEFAULT 'openrouterProvider' CHECK (setting_key = 'openrouterProvider'),
  rule_type TEXT NOT NULL CHECK (rule_type IN ('order', 'only', 'ignore')),
  position INTEGER NOT NULL CHECK (position >= 0),
  provider TEXT NOT NULL,
  PRIMARY KEY (setting_key, rule_type, position),
  FOREIGN KEY (setting_key) REFERENCES system__settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS character__characters (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL CHECK (position >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('character', 'group')),
  name TEXT NOT NULL DEFAULT '',
  image TEXT,
  first_message TEXT NOT NULL DEFAULT '',
  description TEXT,
  notes TEXT,
  creator_notes TEXT,
  system_prompt TEXT,
  post_history_instructions TEXT,
  personality TEXT,
  scenario TEXT,
  example_message TEXT,
  creator TEXT,
  character_version TEXT,
  nickname TEXT,
  view_screen TEXT,
  chat_page INTEGER NOT NULL DEFAULT 0,
  first_message_index INTEGER,
  utility_bot INTEGER,
  is_private INTEGER,
  realm_id TEXT,
  license TEXT,
  default_variables TEXT,
  additional_text TEXT,
  translator_note TEXT,
  background_html TEXT,
  background_css TEXT,
  creation_time INTEGER,
  modification_time INTEGER,
  last_interaction_time INTEGER,
  trash_time INTEGER,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS character__attributes (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (character_id, key)
);
CREATE TABLE IF NOT EXISTS character__tags (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  tag TEXT NOT NULL,
  PRIMARY KEY (character_id, position)
);
CREATE TABLE IF NOT EXISTS character__greetings (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  greeting_type TEXT NOT NULL CHECK (greeting_type IN ('alternate', 'group-only')),
  position INTEGER NOT NULL CHECK (position >= 0),
  content TEXT NOT NULL,
  PRIMARY KEY (character_id, greeting_type, position)
);
CREATE TABLE IF NOT EXISTS character__biases (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  phrase TEXT NOT NULL,
  bias REAL NOT NULL,
  PRIMARY KEY (character_id, position)
);
CREATE TABLE IF NOT EXISTS character__emotions (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  emotion TEXT NOT NULL,
  asset TEXT NOT NULL,
  PRIMARY KEY (character_id, position)
);
CREATE TABLE IF NOT EXISTS character__modules (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  module_id TEXT NOT NULL,
  PRIMARY KEY (character_id, position)
);
CREATE TABLE IF NOT EXISTS character__group_members (
  group_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  character_id TEXT NOT NULL,
  talk_weight REAL,
  active INTEGER,
  PRIMARY KEY (group_id, position)
);
CREATE TABLE IF NOT EXISTS character__chat_folders (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  folder_id TEXT NOT NULL,
  name TEXT,
  color TEXT,
  folded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (character_id, position),
  UNIQUE (character_id, folder_id)
);
CREATE TABLE IF NOT EXISTS character__scripts (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  script_kind TEXT NOT NULL CHECK (script_kind IN ('custom', 'trigger')),
  position INTEGER NOT NULL CHECK (position >= 0),
  comment TEXT,
  input_text TEXT,
  output_text TEXT,
  script_type TEXT,
  flag TEXT,
  able_flag INTEGER,
  trigger_payload TEXT,
  PRIMARY KEY (character_id, script_kind, position)
);
CREATE TABLE IF NOT EXISTS character__sd_data (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (character_id, position)
);
CREATE TABLE IF NOT EXISTS character__assets (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  asset_source TEXT NOT NULL CHECK (asset_source IN ('additional', 'character-card')),
  asset_type TEXT,
  uri TEXT,
  name TEXT,
  extension TEXT,
  extra_value TEXT,
  PRIMARY KEY (character_id, position)
);
CREATE TABLE IF NOT EXISTS character__lore_entries (
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  lore_id TEXT,
  primary_key TEXT NOT NULL DEFAULT '',
  secondary_key TEXT NOT NULL DEFAULT '',
  insert_order INTEGER NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'normal',
  always_active INTEGER NOT NULL DEFAULT 0,
  selective INTEGER NOT NULL DEFAULT 0,
  case_sensitive INTEGER,
  activation_percent REAL,
  use_regex INTEGER,
  book_version INTEGER,
  folder TEXT,
  cache_payload TEXT,
  PRIMARY KEY (character_id, position)
);
CREATE TABLE IF NOT EXISTS chat__chats (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES character__characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  sd_data TEXT,
  supa_memory_data TEXT,
  last_memory TEXT,
  is_streaming INTEGER,
  streaming_optimization_mode TEXT,
  bound_persona_id TEXT,
  first_message_index INTEGER,
  folder_id TEXT,
  last_message_time INTEGER,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS chat__attributes (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (chat_id, key)
);
CREATE TABLE IF NOT EXISTS chat__suggestions (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  content TEXT NOT NULL,
  PRIMARY KEY (chat_id, position)
);
CREATE TABLE IF NOT EXISTS chat__modules (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  module_id TEXT NOT NULL,
  PRIMARY KEY (chat_id, position)
);
CREATE TABLE IF NOT EXISTS chat__script_state (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  key TEXT NOT NULL,
  value_type TEXT NOT NULL CHECK (value_type IN ('text', 'number', 'boolean', 'null')),
  text_value TEXT,
  number_value REAL,
  boolean_value INTEGER,
  PRIMARY KEY (chat_id, key),
  CHECK ((value_type = 'text' AND text_value IS NOT NULL AND number_value IS NULL AND boolean_value IS NULL) OR (value_type = 'number' AND text_value IS NULL AND number_value IS NOT NULL AND boolean_value IS NULL) OR (value_type = 'boolean' AND text_value IS NULL AND number_value IS NULL AND boolean_value IS NOT NULL) OR (value_type = 'null' AND text_value IS NULL AND number_value IS NULL AND boolean_value IS NULL))
);
CREATE TABLE IF NOT EXISTS chat__bookmarks (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  message_id TEXT NOT NULL,
  name TEXT,
  PRIMARY KEY (chat_id, position)
);
CREATE TABLE IF NOT EXISTS chat__memory (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  memory_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (chat_id, memory_type)
);
CREATE TABLE IF NOT EXISTS chat__lore_entries (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  lore_id TEXT,
  primary_key TEXT NOT NULL DEFAULT '',
  secondary_key TEXT NOT NULL DEFAULT '',
  insert_order INTEGER NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'normal',
  always_active INTEGER NOT NULL DEFAULT 0,
  selective INTEGER NOT NULL DEFAULT 0,
  case_sensitive INTEGER,
  activation_percent REAL,
  use_regex INTEGER,
  book_version INTEGER,
  folder TEXT,
  cache_payload TEXT,
  PRIMARY KEY (chat_id, position)
);
CREATE TABLE IF NOT EXISTS chat__messages (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  role TEXT NOT NULL CHECK (role IN ('user', 'char')),
  content_text TEXT,
  content_binary TEXT,
  saying_character_id TEXT,
  sent_time INTEGER,
  sender_name TEXT,
  other_user INTEGER,
  disabled_scope TEXT CHECK (disabled_scope IN ('false', 'true', 'allBefore')),
  is_comment INTEGER,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (chat_id, id),
  CHECK ((content_text IS NULL) <> (content_binary IS NULL))
);
CREATE TABLE IF NOT EXISTS chat__branches (
  chat_id TEXT NOT NULL REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  id TEXT NOT NULL,
  parent_branch_id TEXT,
  fork_message_id TEXT,
  head_message_id TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('root', 'manual', 'reroll')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, id),
  FOREIGN KEY (chat_id, parent_branch_id) REFERENCES chat__branches(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS chat__active_branches (
  chat_id TEXT PRIMARY KEY REFERENCES chat__chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  branch_id TEXT NOT NULL,
  FOREIGN KEY (chat_id, branch_id) REFERENCES chat__branches(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS chat__message_branch_links (
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  parent_message_id TEXT,
  origin_branch_id TEXT NOT NULL,
  PRIMARY KEY (chat_id, message_id),
  FOREIGN KEY (chat_id, message_id) REFERENCES chat__messages(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (chat_id, origin_branch_id) REFERENCES chat__branches(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS chat__message_attributes (
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (chat_id, message_id, key),
  FOREIGN KEY (chat_id, message_id) REFERENCES chat__messages(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS chat__message_generation (
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  model TEXT,
  generation_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  max_context INTEGER,
  stage1_time REAL,
  stage2_time REAL,
  stage3_time REAL,
  stage4_time REAL,
  PRIMARY KEY (chat_id, message_id),
  FOREIGN KEY (chat_id, message_id) REFERENCES chat__messages(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS chat__message_prompt_info (
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  prompt_name TEXT,
  PRIMARY KEY (chat_id, message_id),
  FOREIGN KEY (chat_id, message_id) REFERENCES chat__messages(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS chat__message_prompt_toggles (
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  toggle_key TEXT NOT NULL,
  toggle_value TEXT,
  PRIMARY KEY (chat_id, message_id, position),
  FOREIGN KEY (chat_id, message_id) REFERENCES chat__messages(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS chat__message_prompt_items (
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  payload TEXT NOT NULL,
  PRIMARY KEY (chat_id, message_id, position),
  FOREIGN KEY (chat_id, message_id) REFERENCES chat__messages(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__archives (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('character', 'chat', 'legacy')),
  owner_character_id TEXT,
  character_kind TEXT CHECK (character_kind IN ('character', 'group')),
  character_name TEXT,
  character_image TEXT,
  character_first_message TEXT,
  character_description TEXT,
  character_notes TEXT,
  character_creator_notes TEXT,
  character_system_prompt TEXT,
  character_post_history_instructions TEXT,
  character_personality TEXT,
  character_scenario TEXT,
  character_example_message TEXT,
  character_creator TEXT,
  character_version TEXT,
  character_nickname TEXT,
  character_view_screen TEXT,
  character_chat_page INTEGER,
  character_first_message_index INTEGER,
  character_utility_bot INTEGER,
  character_is_private INTEGER,
  character_realm_id TEXT,
  character_license TEXT,
  character_default_variables TEXT,
  character_additional_text TEXT,
  character_translator_note TEXT,
  character_background_html TEXT,
  character_background_css TEXT,
  character_creation_time INTEGER,
  character_modification_time INTEGER,
  character_last_interaction_time INTEGER,
  character_trash_time INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS cold__archive_attributes (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (archive_id, key)
);
CREATE TABLE IF NOT EXISTS cold__field_presence (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('character', 'chat', 'message')),
  chat_position INTEGER NOT NULL DEFAULT -1,
  entity_position INTEGER NOT NULL DEFAULT -1,
  field_name TEXT NOT NULL,
  PRIMARY KEY (archive_id, entity_type, chat_position, entity_position, field_name)
);
CREATE TABLE IF NOT EXISTS cold__character_tags (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__character_greetings (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  greeting_type TEXT NOT NULL CHECK (greeting_type IN ('alternate', 'group-only')),
  position INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (archive_id, greeting_type, position)
);
CREATE TABLE IF NOT EXISTS cold__character_biases (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  phrase TEXT NOT NULL,
  bias REAL NOT NULL,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__character_emotions (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  emotion TEXT NOT NULL,
  asset TEXT NOT NULL,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__character_modules (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  module_id TEXT NOT NULL,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__group_members (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  character_id TEXT NOT NULL,
  talk_weight REAL,
  active INTEGER,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__chat_folders (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  folder_id TEXT NOT NULL,
  name TEXT,
  color TEXT,
  folded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__character_scripts (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  script_kind TEXT NOT NULL CHECK (script_kind IN ('custom', 'trigger')),
  position INTEGER NOT NULL,
  comment TEXT,
  input_text TEXT,
  output_text TEXT,
  script_type TEXT,
  flag TEXT,
  able_flag INTEGER,
  trigger_payload TEXT,
  PRIMARY KEY (archive_id, script_kind, position)
);
CREATE TABLE IF NOT EXISTS cold__character_sd_data (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__character_assets (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  asset_source TEXT NOT NULL CHECK (asset_source IN ('additional', 'character-card')),
  asset_type TEXT,
  uri TEXT,
  name TEXT,
  extension TEXT,
  extra_value TEXT,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__character_lore_entries (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL,
  lore_id TEXT,
  primary_key TEXT NOT NULL DEFAULT '',
  secondary_key TEXT NOT NULL DEFAULT '',
  insert_order INTEGER NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'normal',
  always_active INTEGER NOT NULL DEFAULT 0,
  selective INTEGER NOT NULL DEFAULT 0,
  case_sensitive INTEGER,
  activation_percent REAL,
  use_regex INTEGER,
  book_version INTEGER,
  folder TEXT,
  cache_payload TEXT,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__chats (
  archive_id TEXT NOT NULL REFERENCES cold__archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  original_chat_id TEXT,
  name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  sd_data TEXT,
  supa_memory_data TEXT,
  last_memory TEXT,
  is_streaming INTEGER,
  streaming_optimization_mode TEXT,
  bound_persona_id TEXT,
  first_message_index INTEGER,
  folder_id TEXT,
  last_message_time INTEGER,
  PRIMARY KEY (archive_id, position)
);
CREATE TABLE IF NOT EXISTS cold__chat_attributes (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (archive_id, chat_position, key),
  FOREIGN KEY (archive_id, chat_position) REFERENCES cold__chats(archive_id, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__chat_suggestions (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  position INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (archive_id, chat_position, position),
  FOREIGN KEY (archive_id, chat_position) REFERENCES cold__chats(archive_id, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__chat_modules (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  position INTEGER NOT NULL,
  module_id TEXT NOT NULL,
  PRIMARY KEY (archive_id, chat_position, position),
  FOREIGN KEY (archive_id, chat_position) REFERENCES cold__chats(archive_id, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__chat_script_state (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  key TEXT NOT NULL,
  value_type TEXT NOT NULL CHECK (value_type IN ('text', 'number', 'boolean', 'null')),
  text_value TEXT,
  number_value REAL,
  boolean_value INTEGER,
  PRIMARY KEY (archive_id, chat_position, key),
  FOREIGN KEY (archive_id, chat_position) REFERENCES cold__chats(archive_id, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__chat_bookmarks (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  position INTEGER NOT NULL,
  message_id TEXT NOT NULL,
  name TEXT,
  PRIMARY KEY (archive_id, chat_position, position),
  FOREIGN KEY (archive_id, chat_position) REFERENCES cold__chats(archive_id, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__chat_memory (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  memory_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (archive_id, chat_position, memory_type),
  FOREIGN KEY (archive_id, chat_position) REFERENCES cold__chats(archive_id, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__chat_lore_entries (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  position INTEGER NOT NULL,
  lore_id TEXT,
  primary_key TEXT NOT NULL DEFAULT '',
  secondary_key TEXT NOT NULL DEFAULT '',
  insert_order INTEGER NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'normal',
  always_active INTEGER NOT NULL DEFAULT 0,
  selective INTEGER NOT NULL DEFAULT 0,
  case_sensitive INTEGER,
  activation_percent REAL,
  use_regex INTEGER,
  book_version INTEGER,
  folder TEXT,
  cache_payload TEXT,
  PRIMARY KEY (archive_id, chat_position, position),
  FOREIGN KEY (archive_id, chat_position) REFERENCES cold__chats(archive_id, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__messages (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  original_message_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('user', 'char')),
  content_text TEXT,
  content_binary TEXT,
  saying_character_id TEXT,
  sent_time INTEGER,
  sender_name TEXT,
  other_user INTEGER,
  disabled_scope TEXT CHECK (disabled_scope IN ('false', 'true', 'allBefore')),
  is_comment INTEGER,
  PRIMARY KEY (archive_id, chat_position, position),
  FOREIGN KEY (archive_id, chat_position) REFERENCES cold__chats(archive_id, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CHECK ((content_text IS NULL) <> (content_binary IS NULL))
);
CREATE TABLE IF NOT EXISTS cold__message_attributes (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  message_position INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (archive_id, chat_position, message_position, key),
  FOREIGN KEY (archive_id, chat_position, message_position) REFERENCES cold__messages(archive_id, chat_position, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__message_generation (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  message_position INTEGER NOT NULL,
  model TEXT,
  generation_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  max_context INTEGER,
  stage1_time REAL,
  stage2_time REAL,
  stage3_time REAL,
  stage4_time REAL,
  PRIMARY KEY (archive_id, chat_position, message_position),
  FOREIGN KEY (archive_id, chat_position, message_position) REFERENCES cold__messages(archive_id, chat_position, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__message_prompt_info (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  message_position INTEGER NOT NULL,
  prompt_name TEXT,
  PRIMARY KEY (archive_id, chat_position, message_position),
  FOREIGN KEY (archive_id, chat_position, message_position) REFERENCES cold__messages(archive_id, chat_position, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__message_prompt_toggles (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  message_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  toggle_key TEXT NOT NULL,
  toggle_value TEXT,
  PRIMARY KEY (archive_id, chat_position, message_position, position),
  FOREIGN KEY (archive_id, chat_position, message_position) REFERENCES cold__messages(archive_id, chat_position, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__message_prompt_items (
  archive_id TEXT NOT NULL,
  chat_position INTEGER NOT NULL,
  message_position INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  payload TEXT NOT NULL,
  PRIMARY KEY (archive_id, chat_position, message_position, position),
  FOREIGN KEY (archive_id, chat_position, message_position) REFERENCES cold__messages(archive_id, chat_position, position) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS cold__legacy_imports (
  id TEXT PRIMARY KEY,
  imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS system__global_author_notes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL CHECK (length(content_hash) = 64 AND content_hash NOT GLOB '*[^a-f0-9]*'),
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS system__global_author_note_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  allow_script_write INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS system__restore_queue (
  singleton INTEGER PRIMARY KEY DEFAULT 1 CHECK (singleton = 1),
  source_revision INTEGER NOT NULL DEFAULT 0,
  total_records INTEGER NOT NULL DEFAULT 0,
  appended_records INTEGER NOT NULL DEFAULT 0,
  declared_at TEXT
);
CREATE TABLE IF NOT EXISTS system__restore_records (
  sequence_no INTEGER PRIMARY KEY AUTOINCREMENT,
  payload TEXT NOT NULL
);

-- Seed singleton rows matching drivers/postgres/schema.sql.
INSERT OR IGNORE INTO system__storage_meta (singleton, schema_version, schema_layout, revision, initialized, updated_at) VALUES (1, 4, 'relational-schema-v3', 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT OR IGNORE INTO system__asset_catalog_state (singleton, initialized, source_id, synced_at) VALUES (1, 0, NULL, NULL);
INSERT OR IGNORE INTO system__global_author_notes (id, name, content, content_hash, updated_at) VALUES ('__none__', '', '', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 0);
INSERT OR IGNORE INTO system__global_author_note_settings (singleton, allow_script_write, updated_at) VALUES (1, 0, 0);

-- Indexes matching drivers/postgres/schema.sql.
CREATE INDEX IF NOT EXISTS system__asset_catalog_updated_idx ON system__asset_catalog (updated_at DESC);
CREATE INDEX IF NOT EXISTS system__revisions_created_idx ON system__revisions (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS system__audit_revision_sequence_idx ON system__audit_log (revision_id DESC, sequence DESC);
CREATE INDEX IF NOT EXISTS system__audit_table_revision_idx ON system__audit_log (table_name, revision_id DESC);
CREATE INDEX IF NOT EXISTS system__setting_values_parent_idx ON system__setting_values (setting_key, parent_node_id, position, node_id);
CREATE INDEX IF NOT EXISTS system__module_values_parent_idx ON system__module_values (module_id, parent_node_id, position, node_id);
CREATE INDEX IF NOT EXISTS system__plugin_records_enabled_position_idx ON system__plugin_records (enabled, position);
CREATE INDEX IF NOT EXISTS system__plugin_values_parent_idx ON system__plugin_values (plugin_id, parent_node_id, position, node_id);
CREATE INDEX IF NOT EXISTS system__bot_presets_model_idx ON system__bot_presets (api_type, ai_model);
CREATE INDEX IF NOT EXISTS system__personas_id_idx ON system__personas (persona_id) WHERE persona_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS system__modules_id_idx ON system__modules (module_id) WHERE module_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS system__plugins_name_idx ON system__plugins (name);
CREATE INDEX IF NOT EXISTS system__global_lore_primary_idx ON system__global_lore_entries (primary_key);
CREATE INDEX IF NOT EXISTS system__hotkeys_action_idx ON system__hotkeys (action);
CREATE INDEX IF NOT EXISTS system__custom_models_id_idx ON system__custom_models (id) WHERE id IS NOT NULL;
CREATE INDEX IF NOT EXISTS system__loadouts_last_used_idx ON system__loadouts (last_used DESC) WHERE last_used IS NOT NULL;
CREATE INDEX IF NOT EXISTS system__loadout_character_idx ON system__loadout_character_refs (character_id);
CREATE INDEX IF NOT EXISTS system__loadout_module_idx ON system__loadout_module_refs (module_id);
CREATE INDEX IF NOT EXISTS system__ordered_text_value_idx ON system__ordered_text_settings (setting_key, value);
CREATE INDEX IF NOT EXISTS system__bias_phrase_idx ON system__bias_entries (phrase);
CREATE INDEX IF NOT EXISTS system__fallback_model_idx ON system__fallback_models (model);
CREATE INDEX IF NOT EXISTS system__openrouter_provider_idx ON system__openrouter_provider_rules (provider, rule_type);
CREATE INDEX IF NOT EXISTS character__characters_position_idx ON character__characters (position);
CREATE INDEX IF NOT EXISTS character__characters_kind_position_idx ON character__characters (kind, position);
CREATE INDEX IF NOT EXISTS character__characters_lower_name_idx ON character__characters (LOWER(name));
CREATE INDEX IF NOT EXISTS character__character_tags_tag_idx ON character__tags (tag);
CREATE INDEX IF NOT EXISTS character__character_modules_module_idx ON character__modules (module_id);
CREATE INDEX IF NOT EXISTS character__group_members_character_idx ON character__group_members (character_id);
CREATE INDEX IF NOT EXISTS character__character_lore_primary_key_idx ON character__lore_entries (primary_key);
CREATE INDEX IF NOT EXISTS chat__chats_character_position_idx ON chat__chats (character_id, position);
CREATE INDEX IF NOT EXISTS chat__chats_folder_idx ON chat__chats (character_id, folder_id) WHERE folder_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS chat__chats_last_message_idx ON chat__chats (last_message_time DESC) WHERE last_message_time IS NOT NULL;
CREATE INDEX IF NOT EXISTS chat__chats_lower_name_idx ON chat__chats (LOWER(name));
CREATE INDEX IF NOT EXISTS chat__chat_bookmarks_message_idx ON chat__bookmarks (chat_id, message_id);
CREATE INDEX IF NOT EXISTS chat__messages_chat_position_idx ON chat__messages (chat_id, position);
CREATE INDEX IF NOT EXISTS chat__messages_role_idx ON chat__messages (role);
CREATE INDEX IF NOT EXISTS chat__messages_sent_time_idx ON chat__messages (sent_time DESC) WHERE sent_time IS NOT NULL;
CREATE INDEX IF NOT EXISTS chat__branches_parent_idx ON chat__branches (chat_id, parent_branch_id, created_at);
CREATE INDEX IF NOT EXISTS chat__message_branch_parent_idx ON chat__message_branch_links (chat_id, parent_message_id);
CREATE INDEX IF NOT EXISTS chat__message_branch_origin_idx ON chat__message_branch_links (chat_id, origin_branch_id);
CREATE INDEX IF NOT EXISTS chat__message_generation_model_idx ON chat__message_generation (model) WHERE model IS NOT NULL;
CREATE INDEX IF NOT EXISTS cold__cold_archives_kind_updated_idx ON cold__archives (kind, updated_at DESC);
CREATE INDEX IF NOT EXISTS cold__cold_archives_owner_idx ON cold__archives (owner_character_id) WHERE owner_character_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS cold__cold_messages_role_idx ON cold__messages (role);
CREATE INDEX IF NOT EXISTS cold__cold_message_generation_model_idx ON cold__message_generation (model) WHERE model IS NOT NULL;
CREATE INDEX IF NOT EXISTS system__restore_records_sequence_idx ON system__restore_records (sequence_no);

-- Unified active + cold messages view matching chat.all_messages.
CREATE VIEW IF NOT EXISTS chat__all_messages AS
SELECT
  'active' AS storage_state,
  NULL AS archive_id,
  chat_id,
  id AS message_id,
  position,
  role,
  content_text,
  content_binary,
  sent_time,
  sender_name
FROM chat__messages
UNION ALL
SELECT
  'cold' AS storage_state,
  archive_id,
  NULL AS chat_id,
  original_message_id AS message_id,
  position,
  role,
  content_text,
  content_binary,
  sent_time,
  sender_name
FROM cold__messages;

-- Defensive triggers keeping chat__chats.last_message_time in sync (compatible with SQLite 3.9+).
CREATE TRIGGER IF NOT EXISTS messages_last_message_time_after_insert
AFTER INSERT ON chat__messages
WHEN COALESCE((SELECT suppressed FROM system__write_guards WHERE key = 'last_message_time'), 0) = 0
BEGIN
  UPDATE chat__chats
     SET last_message_time = (
       SELECT m.sent_time
         FROM chat__messages AS m
        WHERE m.chat_id = NEW.chat_id
        ORDER BY m.position DESC, (m.sent_time IS NULL) ASC, m.sent_time DESC, m.id DESC
        LIMIT 1
     ),
     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE id = NEW.chat_id;
END;
CREATE TRIGGER IF NOT EXISTS messages_last_message_time_after_update
AFTER UPDATE ON chat__messages
WHEN COALESCE((SELECT suppressed FROM system__write_guards WHERE key = 'last_message_time'), 0) = 0
BEGIN
  UPDATE chat__chats
     SET last_message_time = (
       SELECT m.sent_time
         FROM chat__messages AS m
        WHERE m.chat_id = OLD.chat_id
        ORDER BY m.position DESC, (m.sent_time IS NULL) ASC, m.sent_time DESC, m.id DESC
        LIMIT 1
     ),
     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE id = OLD.chat_id;
  UPDATE chat__chats
     SET last_message_time = (
       SELECT m.sent_time
         FROM chat__messages AS m
        WHERE m.chat_id = NEW.chat_id
        ORDER BY m.position DESC, (m.sent_time IS NULL) ASC, m.sent_time DESC, m.id DESC
        LIMIT 1
     ),
     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE id = NEW.chat_id AND NEW.chat_id <> OLD.chat_id;
END;
CREATE TRIGGER IF NOT EXISTS messages_last_message_time_after_delete
AFTER DELETE ON chat__messages
WHEN COALESCE((SELECT suppressed FROM system__write_guards WHERE key = 'last_message_time'), 0) = 0
BEGIN
  UPDATE chat__chats
     SET last_message_time = (
       SELECT m.sent_time
         FROM chat__messages AS m
        WHERE m.chat_id = OLD.chat_id
        ORDER BY m.position DESC, (m.sent_time IS NULL) ASC, m.sent_time DESC, m.id DESC
        LIMIT 1
     ),
     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE id = OLD.chat_id;
END;
