CREATE SCHEMA IF NOT EXISTS system;
CREATE SCHEMA IF NOT EXISTS character;
CREATE SCHEMA IF NOT EXISTS chat;
CREATE SCHEMA IF NOT EXISTS cold;

CREATE TABLE IF NOT EXISTS system.storage_meta (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    schema_version INTEGER NOT NULL DEFAULT 4,
    schema_layout TEXT NOT NULL DEFAULT 'relational-schema-v3',
    revision BIGINT NOT NULL DEFAULT 0,
    initialized BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO system.storage_meta (singleton, schema_version, schema_layout)
VALUES (TRUE, 4, 'relational-schema-v3')
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS system.asset_catalog_state (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    initialized BOOLEAN NOT NULL DEFAULT FALSE,
    source_id TEXT,
    synced_at TIMESTAMPTZ
);

ALTER TABLE system.asset_catalog_state
ADD COLUMN IF NOT EXISTS source_id TEXT;

INSERT INTO system.asset_catalog_state (singleton)
VALUES (TRUE)
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS system.asset_catalog (
    asset_key TEXT PRIMARY KEY,
    size_bytes BIGINT,
    etag TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS asset_catalog_updated_idx
ON system.asset_catalog (updated_at DESC);

CREATE TABLE IF NOT EXISTS system.revisions (
    id BIGSERIAL PRIMARY KEY,
    storage_revision BIGINT,
    database_initialized BOOLEAN,
    scope TEXT NOT NULL CHECK (scope IN ('database', 'cold-storage', 'restore')),
    action TEXT NOT NULL,
    restored_from_revision BIGINT REFERENCES system.revisions(id) DEFERRABLE INITIALLY DEFERRED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS revisions_created_idx
ON system.revisions (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS system.audit_log (
    sequence BIGSERIAL PRIMARY KEY,
    revision_id BIGINT NOT NULL REFERENCES system.revisions(id) ON DELETE CASCADE,
    table_name TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
    before_row JSONB,
    after_row JSONB,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS audit_revision_sequence_idx
ON system.audit_log (revision_id DESC, sequence DESC);

CREATE INDEX IF NOT EXISTS audit_table_revision_idx
ON system.audit_log (table_name, revision_id DESC);

CREATE OR REPLACE FUNCTION system.record_row_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    current_revision TEXT;
    qualified_table_name TEXT;
BEGIN
    current_revision := current_setting('risu.revision_id', TRUE);
    IF current_revision IS NULL OR current_revision = '' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    IF TG_OP = 'UPDATE' AND to_jsonb(OLD) = to_jsonb(NEW) THEN
        RETURN NEW;
    END IF;

    qualified_table_name := TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME;

    INSERT INTO system.audit_log (revision_id, table_name, operation, before_row, after_row)
    VALUES (
        current_revision::BIGINT,
        qualified_table_name,
        TG_OP,
        CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) ELSE NULL END,
        CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) ELSE NULL END
    );
    RETURN COALESCE(NEW, OLD);
END $$;

CREATE TABLE IF NOT EXISTS system.settings (
    key TEXT PRIMARY KEY,
    text_val TEXT,
    num_val DOUBLE PRECISION,
    bool_val BOOLEAN,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS system.setting_values (
    setting_key TEXT NOT NULL REFERENCES system.settings(key) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    node_id INTEGER NOT NULL,
    parent_node_id INTEGER,
    member_key TEXT,
    encoded_member_key TEXT,
    position INTEGER CHECK (position >= 0),
    value_type TEXT NOT NULL CHECK (value_type IN ('null','text','encoded-text','number','boolean','array','object')),
    text_value TEXT,
    encoded_text_value TEXT,
    number_value DOUBLE PRECISION,
    boolean_value BOOLEAN,
    PRIMARY KEY (setting_key, node_id),
    FOREIGN KEY (setting_key, parent_node_id) REFERENCES system.setting_values(setting_key, node_id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    CHECK (node_id = 0 OR parent_node_id IS NOT NULL),
    CHECK (member_key IS NULL OR encoded_member_key IS NULL),
    CHECK (text_value IS NULL OR encoded_text_value IS NULL)
);
CREATE INDEX IF NOT EXISTS setting_values_parent_idx
ON system.setting_values (setting_key, parent_node_id, position, node_id);

CREATE TABLE IF NOT EXISTS system.module_records (
    module_id TEXT PRIMARY KEY,
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS system.module_values (
    module_id TEXT NOT NULL REFERENCES system.module_records(module_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    node_id INTEGER NOT NULL,
    parent_node_id INTEGER,
    member_key TEXT,
    encoded_member_key TEXT,
    position INTEGER CHECK (position >= 0),
    value_type TEXT NOT NULL CHECK (value_type IN ('null','text','encoded-text','number','boolean','array','object')),
    text_value TEXT,
    encoded_text_value TEXT,
    number_value DOUBLE PRECISION,
    boolean_value BOOLEAN,
    PRIMARY KEY (module_id, node_id),
    FOREIGN KEY (module_id, parent_node_id) REFERENCES system.module_values(module_id, node_id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    CHECK (node_id = 0 OR parent_node_id IS NOT NULL),
    CHECK (member_key IS NULL OR encoded_member_key IS NULL),
    CHECK (text_value IS NULL OR encoded_text_value IS NULL)
);
CREATE INDEX IF NOT EXISTS module_values_parent_idx
ON system.module_values (module_id, parent_node_id, position, node_id);

CREATE TABLE IF NOT EXISTS system.plugin_records (
    plugin_id TEXT PRIMARY KEY,
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    name TEXT NOT NULL UNIQUE,
    display_name TEXT,
    api_version TEXT,
    plugin_version TEXT,
    update_url TEXT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS plugin_records_enabled_position_idx
ON system.plugin_records (enabled, position);

CREATE TABLE IF NOT EXISTS system.plugin_scripts (
    plugin_id TEXT PRIMARY KEY REFERENCES system.plugin_records(plugin_id) ON DELETE CASCADE,
    script TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS system.plugin_values (
    plugin_id TEXT NOT NULL REFERENCES system.plugin_records(plugin_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    node_id INTEGER NOT NULL,
    parent_node_id INTEGER,
    member_key TEXT,
    encoded_member_key TEXT,
    position INTEGER CHECK (position >= 0),
    value_type TEXT NOT NULL CHECK (value_type IN ('null','text','encoded-text','number','boolean','array','object')),
    text_value TEXT,
    encoded_text_value TEXT,
    number_value DOUBLE PRECISION,
    boolean_value BOOLEAN,
    PRIMARY KEY (plugin_id, node_id),
    FOREIGN KEY (plugin_id, parent_node_id) REFERENCES system.plugin_values(plugin_id, node_id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    CHECK (node_id = 0 OR parent_node_id IS NOT NULL),
    CHECK (member_key IS NULL OR encoded_member_key IS NULL),
    CHECK (text_value IS NULL OR encoded_text_value IS NULL)
);
CREATE INDEX IF NOT EXISTS plugin_values_parent_idx
ON system.plugin_values (plugin_id, parent_node_id, position, node_id);

CREATE TABLE IF NOT EXISTS system.plugin_custom_storage (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE system.settings ADD COLUMN IF NOT EXISTS text_val TEXT;
ALTER TABLE system.settings ADD COLUMN IF NOT EXISTS num_val DOUBLE PRECISION;
ALTER TABLE system.settings ADD COLUMN IF NOT EXISTS bool_val BOOLEAN;

CREATE TABLE IF NOT EXISTS system.bot_presets (
    preset_id TEXT PRIMARY KEY,
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    name TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '',
    api_type TEXT NOT NULL DEFAULT '', ai_model TEXT NOT NULL DEFAULT '',
    data JSONB NOT NULL, content_hash TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS bot_presets_model_idx
ON system.bot_presets (api_type, ai_model);

CREATE TABLE IF NOT EXISTS system.personas (
    setting_key TEXT NOT NULL DEFAULT 'personas' CHECK (setting_key = 'personas'),
    position INTEGER NOT NULL CHECK (position >= 0),
    persona_id TEXT,
    name TEXT,
    prompt TEXT,
    icon TEXT,
    large_portrait BOOLEAN,
    note TEXT,
    embedded_module_id TEXT,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS personas_id_idx
ON system.personas (persona_id) WHERE persona_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS system.modules (
    setting_key TEXT NOT NULL DEFAULT 'modules' CHECK (setting_key = 'modules'),
    position INTEGER NOT NULL CHECK (position >= 0),
    module_id TEXT,
    name TEXT,
    description TEXT,
    cjs TEXT,
    low_level_access BOOLEAN,
    hide_icon BOOLEAN,
    background_embedding TEXT,
    namespace TEXT,
    custom_toggle TEXT,
    mcp_url TEXT,
    icon TEXT,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS modules_id_idx
ON system.modules (module_id) WHERE module_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS system.plugins (
    setting_key TEXT NOT NULL CHECK (setting_key IN ('plugins', 'pluginV2')),
    position INTEGER NOT NULL CHECK (position >= 0),
    name TEXT,
    display_name TEXT,
    script TEXT,
    api_version TEXT,
    plugin_version TEXT,
    update_url TEXT,
    enabled BOOLEAN,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS plugins_name_idx ON system.plugins (name);

CREATE TABLE IF NOT EXISTS system.global_lorebooks (
    setting_key TEXT NOT NULL DEFAULT 'loreBook' CHECK (setting_key = 'loreBook'),
    position INTEGER NOT NULL CHECK (position >= 0),
    name TEXT,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.global_lore_entries (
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
    always_active BOOLEAN,
    selective BOOLEAN,
    case_sensitive BOOLEAN,
    activation_percent DOUBLE PRECISION,
    use_regex BOOLEAN,
    book_version INTEGER,
    folder TEXT,
    cache_key TEXT,
    PRIMARY KEY (setting_key, book_position, position),
    FOREIGN KEY (setting_key, book_position)
        REFERENCES system.global_lorebooks(setting_key, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS global_lore_primary_idx
ON system.global_lore_entries (primary_key);

CREATE INDEX IF NOT EXISTS global_lore_content_fts_idx
ON system.global_lore_entries USING GIN (to_tsvector('simple', COALESCE(content, '')));

CREATE TABLE IF NOT EXISTS system.global_lore_cache_items (
    setting_key TEXT NOT NULL DEFAULT 'loreBook' CHECK (setting_key = 'loreBook'),
    book_position INTEGER NOT NULL,
    lore_position INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    value TEXT NOT NULL,
    PRIMARY KEY (setting_key, book_position, lore_position, position),
    FOREIGN KEY (setting_key, book_position, lore_position)
        REFERENCES system.global_lore_entries(setting_key, book_position, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.translator_presets (
    setting_key TEXT NOT NULL DEFAULT 'translatorPresets' CHECK (setting_key = 'translatorPresets'),
    position INTEGER NOT NULL CHECK (position >= 0),
    name TEXT,
    prompt TEXT,
    max_response INTEGER,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.hotkeys (
    setting_key TEXT NOT NULL DEFAULT 'hotkeys' CHECK (setting_key = 'hotkeys'),
    position INTEGER NOT NULL CHECK (position >= 0),
    key TEXT,
    control BOOLEAN,
    shift BOOLEAN,
    alt BOOLEAN,
    action TEXT,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS hotkeys_action_idx ON system.hotkeys (action);

CREATE TABLE IF NOT EXISTS system.custom_models (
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
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS custom_models_id_idx
ON system.custom_models (id) WHERE id IS NOT NULL;

CREATE TABLE IF NOT EXISTS system.custom_model_flags (
    setting_key TEXT NOT NULL DEFAULT 'customModels' CHECK (setting_key = 'customModels'),
    model_position INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    flag INTEGER NOT NULL,
    PRIMARY KEY (setting_key, model_position, position),
    FOREIGN KEY (setting_key, model_position)
        REFERENCES system.custom_models(setting_key, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.loadouts (
    setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
    position INTEGER NOT NULL CHECK (position >= 0),
    id TEXT,
    name TEXT,
    last_used BIGINT,
    favorite BOOLEAN,
    preset_name TEXT,
    persona_id TEXT,
    icons_present BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS loadouts_last_used_idx
ON system.loadouts (last_used DESC) WHERE last_used IS NOT NULL;

CREATE TABLE IF NOT EXISTS system.loadout_character_refs (
    setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
    loadout_position INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    character_id TEXT NOT NULL,
    PRIMARY KEY (setting_key, loadout_position, position),
    FOREIGN KEY (setting_key, loadout_position)
        REFERENCES system.loadouts(setting_key, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS loadout_character_idx
ON system.loadout_character_refs (character_id);

CREATE TABLE IF NOT EXISTS system.loadout_module_refs (
    setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
    loadout_position INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    module_id TEXT NOT NULL,
    PRIMARY KEY (setting_key, loadout_position, position),
    FOREIGN KEY (setting_key, loadout_position)
        REFERENCES system.loadouts(setting_key, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS loadout_module_idx ON system.loadout_module_refs (module_id);

CREATE TABLE IF NOT EXISTS system.loadout_variables (
    setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
    loadout_position INTEGER NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (setting_key, loadout_position, key),
    FOREIGN KEY (setting_key, loadout_position)
        REFERENCES system.loadouts(setting_key, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.loadout_icons (
    setting_key TEXT NOT NULL DEFAULT 'loadouts' CHECK (setting_key = 'loadouts'),
    loadout_position INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    asset_id TEXT NOT NULL,
    PRIMARY KEY (setting_key, loadout_position, position),
    FOREIGN KEY (setting_key, loadout_position)
        REFERENCES system.loadouts(setting_key, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.custom_sidebar_items (
    setting_key TEXT NOT NULL DEFAULT 'customSidebarItems' CHECK (setting_key = 'customSidebarItems'),
    position INTEGER NOT NULL CHECK (position >= 0),
    id TEXT,
    item_type TEXT,
    subtype TEXT,
    label TEXT,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.ordered_text_settings (
    setting_key TEXT NOT NULL CHECK (setting_key IN (
        'formatingOrder', 'localStopStrings', 'enabledModules', 'banCharacterset', 'modelTools'
    )),
    position INTEGER NOT NULL CHECK (position >= 0),
    value TEXT NOT NULL,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS ordered_text_value_idx
ON system.ordered_text_settings (setting_key, value);

CREATE TABLE IF NOT EXISTS system.ordered_number_settings (
    setting_key TEXT NOT NULL CHECK (setting_key = 'customFlags'),
    position INTEGER NOT NULL CHECK (position >= 0),
    value DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.string_map_settings (
    setting_key TEXT NOT NULL CHECK (setting_key IN (
        'globalChatVariables', 'OaiCompAPIKeys', 'seperateModels'
    )),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (setting_key, key),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.bias_entries (
    setting_key TEXT NOT NULL DEFAULT 'bias' CHECK (setting_key = 'bias'),
    position INTEGER NOT NULL CHECK (position >= 0),
    phrase TEXT NOT NULL,
    bias DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS bias_phrase_idx ON system.bias_entries (phrase);

CREATE TABLE IF NOT EXISTS system.additional_parameters (
    setting_key TEXT NOT NULL DEFAULT 'additionalParams' CHECK (setting_key = 'additionalParams'),
    position INTEGER NOT NULL CHECK (position >= 0),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (setting_key, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS system.fallback_models (
    setting_key TEXT NOT NULL DEFAULT 'fallbackModels' CHECK (setting_key = 'fallbackModels'),
    category TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    model TEXT NOT NULL,
    PRIMARY KEY (setting_key, category, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS fallback_model_idx ON system.fallback_models (model);

CREATE TABLE IF NOT EXISTS system.openrouter_provider_rules (
    setting_key TEXT NOT NULL DEFAULT 'openrouterProvider' CHECK (setting_key = 'openrouterProvider'),
    rule_type TEXT NOT NULL CHECK (rule_type IN ('order', 'only', 'ignore')),
    position INTEGER NOT NULL CHECK (position >= 0),
    provider TEXT NOT NULL,
    PRIMARY KEY (setting_key, rule_type, position),
    FOREIGN KEY (setting_key) REFERENCES system.settings(key)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS openrouter_provider_idx
ON system.openrouter_provider_rules (provider, rule_type);

CREATE TABLE IF NOT EXISTS character.characters (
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
    utility_bot BOOLEAN,
    is_private BOOLEAN,
    realm_id TEXT,
    license TEXT,
    default_variables TEXT,
    additional_text TEXT,
    translator_note TEXT,
    background_html TEXT,
    background_css TEXT,
    creation_time BIGINT,
    modification_time BIGINT,
    last_interaction_time BIGINT,
    trash_time BIGINT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS characters_position_idx ON character.characters (position);
CREATE INDEX IF NOT EXISTS characters_kind_position_idx ON character.characters (kind, position);
CREATE INDEX IF NOT EXISTS characters_lower_name_idx ON character.characters (LOWER(name));

CREATE TABLE IF NOT EXISTS character.attributes (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    key TEXT NOT NULL,
    value JSONB NOT NULL,
    PRIMARY KEY (character_id, key)
);

CREATE INDEX IF NOT EXISTS character_attributes_value_gin_idx
ON character.attributes USING GIN (value jsonb_path_ops);

CREATE TABLE IF NOT EXISTS character.tags (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    tag TEXT NOT NULL,
    PRIMARY KEY (character_id, position)
);

CREATE INDEX IF NOT EXISTS character_tags_tag_idx ON character.tags (tag);

CREATE TABLE IF NOT EXISTS character.greetings (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    greeting_type TEXT NOT NULL CHECK (greeting_type IN ('alternate', 'group-only')),
    position INTEGER NOT NULL CHECK (position >= 0),
    content TEXT NOT NULL,
    PRIMARY KEY (character_id, greeting_type, position)
);

CREATE TABLE IF NOT EXISTS character.biases (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    phrase TEXT NOT NULL,
    bias DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (character_id, position)
);

CREATE TABLE IF NOT EXISTS character.emotions (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    emotion TEXT NOT NULL,
    asset TEXT NOT NULL,
    PRIMARY KEY (character_id, position)
);

CREATE TABLE IF NOT EXISTS character.modules (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    module_id TEXT NOT NULL,
    PRIMARY KEY (character_id, position)
);

CREATE INDEX IF NOT EXISTS character_modules_module_idx ON character.modules (module_id);

CREATE TABLE IF NOT EXISTS character.group_members (
    group_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    character_id TEXT NOT NULL,
    talk_weight DOUBLE PRECISION,
    active BOOLEAN,
    PRIMARY KEY (group_id, position)
);

CREATE INDEX IF NOT EXISTS group_members_character_idx ON character.group_members (character_id);

CREATE TABLE IF NOT EXISTS character.chat_folders (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    folder_id TEXT NOT NULL,
    name TEXT,
    color TEXT,
    folded BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (character_id, position),
    UNIQUE (character_id, folder_id)
);

CREATE TABLE IF NOT EXISTS character.scripts (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    script_kind TEXT NOT NULL CHECK (script_kind IN ('custom', 'trigger')),
    position INTEGER NOT NULL CHECK (position >= 0),
    comment TEXT,
    input_text TEXT,
    output_text TEXT,
    script_type TEXT,
    flag TEXT,
    able_flag BOOLEAN,
    trigger_payload JSONB,
    PRIMARY KEY (character_id, script_kind, position)
);

CREATE TABLE IF NOT EXISTS character.sd_data (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (character_id, position)
);

CREATE TABLE IF NOT EXISTS character.assets (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    asset_source TEXT NOT NULL CHECK (asset_source IN ('additional', 'character-card')),
    asset_type TEXT,
    uri TEXT,
    name TEXT,
    extension TEXT,
    extra_value TEXT,
    PRIMARY KEY (character_id, position)
);

CREATE TABLE IF NOT EXISTS character.lore_entries (
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    lore_id TEXT,
    primary_key TEXT NOT NULL DEFAULT '',
    secondary_key TEXT NOT NULL DEFAULT '',
    insert_order INTEGER NOT NULL DEFAULT 0,
    comment TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'normal',
    always_active BOOLEAN NOT NULL DEFAULT FALSE,
    selective BOOLEAN NOT NULL DEFAULT FALSE,
    case_sensitive BOOLEAN,
    activation_percent DOUBLE PRECISION,
    use_regex BOOLEAN,
    book_version INTEGER,
    folder TEXT,
    cache_payload JSONB,
    PRIMARY KEY (character_id, position)
);

CREATE INDEX IF NOT EXISTS character_lore_primary_key_idx
ON character.lore_entries (primary_key);

CREATE TABLE IF NOT EXISTS chat.chats (
    id TEXT PRIMARY KEY,
    character_id TEXT NOT NULL REFERENCES character.characters(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    name TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    sd_data TEXT,
    supa_memory_data TEXT,
    last_memory TEXT,
    is_streaming BOOLEAN,
    streaming_optimization_mode TEXT,
    bound_persona_id TEXT,
    first_message_index INTEGER,
    folder_id TEXT,
    last_message_time BIGINT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS chats_character_position_idx
ON chat.chats (character_id, position);

CREATE INDEX IF NOT EXISTS chats_folder_idx
ON chat.chats (character_id, folder_id) WHERE folder_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS chats_last_message_idx
ON chat.chats (last_message_time DESC) WHERE last_message_time IS NOT NULL;

CREATE INDEX IF NOT EXISTS chats_lower_name_idx ON chat.chats (LOWER(name));

CREATE TABLE IF NOT EXISTS chat.attributes (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    key TEXT NOT NULL,
    value JSONB NOT NULL,
    PRIMARY KEY (chat_id, key)
);

CREATE TABLE IF NOT EXISTS chat.suggestions (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    content TEXT NOT NULL,
    PRIMARY KEY (chat_id, position)
);

CREATE TABLE IF NOT EXISTS chat.modules (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    module_id TEXT NOT NULL,
    PRIMARY KEY (chat_id, position)
);

CREATE TABLE IF NOT EXISTS chat.script_state (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    key TEXT NOT NULL,
    value_type TEXT NOT NULL CHECK (value_type IN ('text', 'number', 'boolean')),
    text_value TEXT,
    number_value DOUBLE PRECISION,
    boolean_value BOOLEAN,
    PRIMARY KEY (chat_id, key),
    CHECK (
        (value_type = 'text' AND text_value IS NOT NULL AND number_value IS NULL AND boolean_value IS NULL)
        OR (value_type = 'number' AND text_value IS NULL AND number_value IS NOT NULL AND boolean_value IS NULL)
        OR (value_type = 'boolean' AND text_value IS NULL AND number_value IS NULL AND boolean_value IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS chat.bookmarks (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    message_id TEXT NOT NULL,
    name TEXT,
    PRIMARY KEY (chat_id, position)
);

CREATE INDEX IF NOT EXISTS chat_bookmarks_message_idx
ON chat.bookmarks (chat_id, message_id);

CREATE TABLE IF NOT EXISTS chat.memory (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    memory_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    PRIMARY KEY (chat_id, memory_type)
);

CREATE TABLE IF NOT EXISTS chat.lore_entries (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    lore_id TEXT,
    primary_key TEXT NOT NULL DEFAULT '',
    secondary_key TEXT NOT NULL DEFAULT '',
    insert_order INTEGER NOT NULL DEFAULT 0,
    comment TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'normal',
    always_active BOOLEAN NOT NULL DEFAULT FALSE,
    selective BOOLEAN NOT NULL DEFAULT FALSE,
    case_sensitive BOOLEAN,
    activation_percent DOUBLE PRECISION,
    use_regex BOOLEAN,
    book_version INTEGER,
    folder TEXT,
    cache_payload JSONB,
    PRIMARY KEY (chat_id, position)
);

CREATE TABLE IF NOT EXISTS chat.messages (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    role TEXT NOT NULL CHECK (role IN ('user', 'char')),
    content_text TEXT,
    content_binary BYTEA,
    saying_character_id TEXT,
    sent_time BIGINT,
    sender_name TEXT,
    other_user BOOLEAN,
    disabled_scope TEXT CHECK (disabled_scope IN ('false', 'true', 'allBefore')),
    is_comment BOOLEAN,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (chat_id, id),
    CHECK ((content_text IS NULL) <> (content_binary IS NULL))
);

CREATE INDEX IF NOT EXISTS messages_chat_position_idx
ON chat.messages (chat_id, position);

CREATE INDEX IF NOT EXISTS messages_role_idx ON chat.messages (role);
CREATE INDEX IF NOT EXISTS messages_sent_time_idx ON chat.messages (sent_time DESC)
WHERE sent_time IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_content_fts_idx
ON chat.messages USING GIN (to_tsvector('simple', COALESCE(content_text, '')));


CREATE TABLE IF NOT EXISTS chat.branches (
    chat_id TEXT NOT NULL REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    id TEXT NOT NULL,
    parent_branch_id TEXT,
    fork_message_id TEXT,
    head_message_id TEXT,
    reason TEXT NOT NULL CHECK (reason IN ('root', 'manual', 'reroll')),
    created_at BIGINT NOT NULL,
    PRIMARY KEY (chat_id, id),
    FOREIGN KEY (chat_id, parent_branch_id) REFERENCES chat.branches(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT branches_fork_message_fk FOREIGN KEY (chat_id, fork_message_id)
        REFERENCES chat.messages(chat_id, id) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT branches_head_message_fk FOREIGN KEY (chat_id, head_message_id)
        REFERENCES chat.messages(chat_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS branches_parent_idx ON chat.branches (chat_id, parent_branch_id, created_at);

CREATE TABLE IF NOT EXISTS chat.active_branches (
    chat_id TEXT PRIMARY KEY REFERENCES chat.chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    branch_id TEXT NOT NULL,
    FOREIGN KEY (chat_id, branch_id) REFERENCES chat.branches(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS chat.message_branch_links (
    chat_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    parent_message_id TEXT,
    origin_branch_id TEXT NOT NULL,
    PRIMARY KEY (chat_id, message_id),
    FOREIGN KEY (chat_id, message_id) REFERENCES chat.messages(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT message_branch_links_parent_message_fk FOREIGN KEY (chat_id, parent_message_id)
        REFERENCES chat.messages(chat_id, id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (chat_id, origin_branch_id) REFERENCES chat.branches(chat_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS message_branch_parent_idx ON chat.message_branch_links (chat_id, parent_message_id);
CREATE INDEX IF NOT EXISTS message_branch_origin_idx ON chat.message_branch_links (chat_id, origin_branch_id);

-- Early branch schemas used composite ON DELETE SET NULL actions, which tried
-- to NULL the NOT NULL chat_id column. Branch references are detached explicitly
-- before message deletion, so keep these FKs restrictive and migrate old schemas.
ALTER TABLE chat.branches
    DROP CONSTRAINT IF EXISTS branches_chat_id_fork_message_id_fkey;
ALTER TABLE chat.branches
    DROP CONSTRAINT IF EXISTS branches_chat_id_head_message_id_fkey;
ALTER TABLE chat.message_branch_links
    DROP CONSTRAINT IF EXISTS message_branch_links_chat_id_parent_message_id_fkey;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'chat.branches'::regclass
           AND conname = 'branches_fork_message_fk'
    ) THEN
        ALTER TABLE chat.branches
            ADD CONSTRAINT branches_fork_message_fk
            FOREIGN KEY (chat_id, fork_message_id)
            REFERENCES chat.messages(chat_id, id)
            DEFERRABLE INITIALLY DEFERRED;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'chat.branches'::regclass
           AND conname = 'branches_head_message_fk'
    ) THEN
        ALTER TABLE chat.branches
            ADD CONSTRAINT branches_head_message_fk
            FOREIGN KEY (chat_id, head_message_id)
            REFERENCES chat.messages(chat_id, id)
            DEFERRABLE INITIALLY DEFERRED;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'chat.message_branch_links'::regclass
           AND conname = 'message_branch_links_parent_message_fk'
    ) THEN
        ALTER TABLE chat.message_branch_links
            ADD CONSTRAINT message_branch_links_parent_message_fk
            FOREIGN KEY (chat_id, parent_message_id)
            REFERENCES chat.messages(chat_id, id)
            DEFERRABLE INITIALLY DEFERRED;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS chat.message_attributes (
    chat_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value JSONB NOT NULL,
    PRIMARY KEY (chat_id, message_id, key),
    FOREIGN KEY (chat_id, message_id) REFERENCES chat.messages(chat_id, id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS chat.message_generation (
    chat_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    model TEXT,
    generation_id TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    max_context INTEGER,
    stage1_time DOUBLE PRECISION,
    stage2_time DOUBLE PRECISION,
    stage3_time DOUBLE PRECISION,
    stage4_time DOUBLE PRECISION,
    PRIMARY KEY (chat_id, message_id),
    FOREIGN KEY (chat_id, message_id) REFERENCES chat.messages(chat_id, id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS message_generation_model_idx
ON chat.message_generation (model) WHERE model IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat.message_prompt_info (
    chat_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    prompt_name TEXT,
    PRIMARY KEY (chat_id, message_id),
    FOREIGN KEY (chat_id, message_id) REFERENCES chat.messages(chat_id, id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS chat.message_prompt_toggles (
    chat_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    toggle_key TEXT NOT NULL,
    toggle_value TEXT,
    PRIMARY KEY (chat_id, message_id, position),
    FOREIGN KEY (chat_id, message_id) REFERENCES chat.messages(chat_id, id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS chat.message_prompt_items (
    chat_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    payload JSONB NOT NULL,
    PRIMARY KEY (chat_id, message_id, position),
    FOREIGN KEY (chat_id, message_id) REFERENCES chat.messages(chat_id, id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.archives (
    id UUID PRIMARY KEY,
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
    character_utility_bot BOOLEAN,
    character_is_private BOOLEAN,
    character_realm_id TEXT,
    character_license TEXT,
    character_default_variables TEXT,
    character_additional_text TEXT,
    character_translator_note TEXT,
    character_background_html TEXT,
    character_background_css TEXT,
    character_creation_time BIGINT,
    character_modification_time BIGINT,
    character_last_interaction_time BIGINT,
    character_trash_time BIGINT,
    revision BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS cold_archives_kind_updated_idx
ON cold.archives (kind, updated_at DESC);

CREATE INDEX IF NOT EXISTS cold_archives_owner_idx
ON cold.archives (owner_character_id) WHERE owner_character_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS cold.archive_attributes (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    key TEXT NOT NULL,
    value JSONB NOT NULL,
    PRIMARY KEY (archive_id, key)
);

CREATE TABLE IF NOT EXISTS cold.field_presence (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('character', 'chat', 'message')),
    chat_position INTEGER NOT NULL DEFAULT -1,
    entity_position INTEGER NOT NULL DEFAULT -1,
    field_name TEXT NOT NULL,
    PRIMARY KEY (archive_id, entity_type, chat_position, entity_position, field_name)
);

CREATE TABLE IF NOT EXISTS cold.character_tags (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.character_greetings (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    greeting_type TEXT NOT NULL CHECK (greeting_type IN ('alternate', 'group-only')),
    position INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (archive_id, greeting_type, position)
);

CREATE TABLE IF NOT EXISTS cold.character_biases (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    phrase TEXT NOT NULL,
    bias DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.character_emotions (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    emotion TEXT NOT NULL,
    asset TEXT NOT NULL,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.character_modules (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    module_id TEXT NOT NULL,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.group_members (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    character_id TEXT NOT NULL,
    talk_weight DOUBLE PRECISION,
    active BOOLEAN,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.chat_folders (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    folder_id TEXT NOT NULL,
    name TEXT,
    color TEXT,
    folded BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.character_scripts (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    script_kind TEXT NOT NULL CHECK (script_kind IN ('custom', 'trigger')),
    position INTEGER NOT NULL,
    comment TEXT,
    input_text TEXT,
    output_text TEXT,
    script_type TEXT,
    flag TEXT,
    able_flag BOOLEAN,
    trigger_payload JSONB,
    PRIMARY KEY (archive_id, script_kind, position)
);

CREATE TABLE IF NOT EXISTS cold.character_sd_data (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.character_assets (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    asset_source TEXT NOT NULL CHECK (asset_source IN ('additional', 'character-card')),
    asset_type TEXT,
    uri TEXT,
    name TEXT,
    extension TEXT,
    extra_value TEXT,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.character_lore_entries (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL,
    lore_id TEXT,
    primary_key TEXT NOT NULL DEFAULT '',
    secondary_key TEXT NOT NULL DEFAULT '',
    insert_order INTEGER NOT NULL DEFAULT 0,
    comment TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'normal',
    always_active BOOLEAN NOT NULL DEFAULT FALSE,
    selective BOOLEAN NOT NULL DEFAULT FALSE,
    case_sensitive BOOLEAN,
    activation_percent DOUBLE PRECISION,
    use_regex BOOLEAN,
    book_version INTEGER,
    folder TEXT,
    cache_payload JSONB,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.chats (
    archive_id UUID NOT NULL REFERENCES cold.archives(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    position INTEGER NOT NULL CHECK (position >= 0),
    original_chat_id TEXT,
    name TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    sd_data TEXT,
    supa_memory_data TEXT,
    last_memory TEXT,
    is_streaming BOOLEAN,
    streaming_optimization_mode TEXT,
    bound_persona_id TEXT,
    first_message_index INTEGER,
    folder_id TEXT,
    last_message_time BIGINT,
    PRIMARY KEY (archive_id, position)
);

CREATE TABLE IF NOT EXISTS cold.chat_attributes (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    key TEXT NOT NULL,
    value JSONB NOT NULL,
    PRIMARY KEY (archive_id, chat_position, key),
    FOREIGN KEY (archive_id, chat_position) REFERENCES cold.chats(archive_id, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.chat_suggestions (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (archive_id, chat_position, position),
    FOREIGN KEY (archive_id, chat_position) REFERENCES cold.chats(archive_id, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.chat_modules (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    module_id TEXT NOT NULL,
    PRIMARY KEY (archive_id, chat_position, position),
    FOREIGN KEY (archive_id, chat_position) REFERENCES cold.chats(archive_id, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.chat_script_state (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    key TEXT NOT NULL,
    value_type TEXT NOT NULL CHECK (value_type IN ('text', 'number', 'boolean')),
    text_value TEXT,
    number_value DOUBLE PRECISION,
    boolean_value BOOLEAN,
    PRIMARY KEY (archive_id, chat_position, key),
    FOREIGN KEY (archive_id, chat_position) REFERENCES cold.chats(archive_id, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.chat_bookmarks (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    message_id TEXT NOT NULL,
    name TEXT,
    PRIMARY KEY (archive_id, chat_position, position),
    FOREIGN KEY (archive_id, chat_position) REFERENCES cold.chats(archive_id, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.chat_memory (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    memory_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    PRIMARY KEY (archive_id, chat_position, memory_type),
    FOREIGN KEY (archive_id, chat_position) REFERENCES cold.chats(archive_id, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.chat_lore_entries (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    lore_id TEXT,
    primary_key TEXT NOT NULL DEFAULT '',
    secondary_key TEXT NOT NULL DEFAULT '',
    insert_order INTEGER NOT NULL DEFAULT 0,
    comment TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'normal',
    always_active BOOLEAN NOT NULL DEFAULT FALSE,
    selective BOOLEAN NOT NULL DEFAULT FALSE,
    case_sensitive BOOLEAN,
    activation_percent DOUBLE PRECISION,
    use_regex BOOLEAN,
    book_version INTEGER,
    folder TEXT,
    cache_payload JSONB,
    PRIMARY KEY (archive_id, chat_position, position),
    FOREIGN KEY (archive_id, chat_position) REFERENCES cold.chats(archive_id, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.messages (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    original_message_id TEXT,
    role TEXT NOT NULL CHECK (role IN ('user', 'char')),
    content_text TEXT,
    content_binary BYTEA,
    saying_character_id TEXT,
    sent_time BIGINT,
    sender_name TEXT,
    other_user BOOLEAN,
    disabled_scope TEXT CHECK (disabled_scope IN ('false', 'true', 'allBefore')),
    is_comment BOOLEAN,
    PRIMARY KEY (archive_id, chat_position, position),
    FOREIGN KEY (archive_id, chat_position) REFERENCES cold.chats(archive_id, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    CHECK ((content_text IS NULL) <> (content_binary IS NULL))
);

CREATE INDEX IF NOT EXISTS cold_messages_role_idx ON cold.messages (role);
CREATE INDEX IF NOT EXISTS cold_messages_content_fts_idx
ON cold.messages USING GIN (to_tsvector('simple', COALESCE(content_text, '')));

CREATE TABLE IF NOT EXISTS cold.message_attributes (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    message_position INTEGER NOT NULL,
    key TEXT NOT NULL,
    value JSONB NOT NULL,
    PRIMARY KEY (archive_id, chat_position, message_position, key),
    FOREIGN KEY (archive_id, chat_position, message_position)
        REFERENCES cold.messages(archive_id, chat_position, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.message_generation (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    message_position INTEGER NOT NULL,
    model TEXT,
    generation_id TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    max_context INTEGER,
    stage1_time DOUBLE PRECISION,
    stage2_time DOUBLE PRECISION,
    stage3_time DOUBLE PRECISION,
    stage4_time DOUBLE PRECISION,
    PRIMARY KEY (archive_id, chat_position, message_position),
    FOREIGN KEY (archive_id, chat_position, message_position)
        REFERENCES cold.messages(archive_id, chat_position, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS cold_message_generation_model_idx
ON cold.message_generation (model) WHERE model IS NOT NULL;

CREATE TABLE IF NOT EXISTS cold.message_prompt_info (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    message_position INTEGER NOT NULL,
    prompt_name TEXT,
    PRIMARY KEY (archive_id, chat_position, message_position),
    FOREIGN KEY (archive_id, chat_position, message_position)
        REFERENCES cold.messages(archive_id, chat_position, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.message_prompt_toggles (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    message_position INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    toggle_key TEXT NOT NULL,
    toggle_value TEXT,
    PRIMARY KEY (archive_id, chat_position, message_position, position),
    FOREIGN KEY (archive_id, chat_position, message_position)
        REFERENCES cold.messages(archive_id, chat_position, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.message_prompt_items (
    archive_id UUID NOT NULL,
    chat_position INTEGER NOT NULL,
    message_position INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    payload JSONB NOT NULL,
    PRIMARY KEY (archive_id, chat_position, message_position, position),
    FOREIGN KEY (archive_id, chat_position, message_position)
        REFERENCES cold.messages(archive_id, chat_position, position)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS cold.legacy_imports (
    id UUID PRIMARY KEY,
    imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE VIEW chat.all_messages AS
SELECT
    'active'::TEXT AS storage_state,
    NULL::UUID AS archive_id,
    chat_id,
    id AS message_id,
    position,
    role,
    content_text,
    content_binary,
    sent_time,
    sender_name
FROM chat.messages
UNION ALL
SELECT
    'cold'::TEXT AS storage_state,
    archive_id,
    NULL::TEXT AS chat_id,
    original_message_id AS message_id,
    position,
    role,
    content_text,
    content_binary,
    sent_time,
    sender_name
FROM cold.messages;

CREATE TABLE IF NOT EXISTS system.global_author_notes (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
 content_hash TEXT NOT NULL CHECK(content_hash ~ '^[a-f0-9]{64}$'), updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS system.global_author_note_settings (
 singleton INTEGER PRIMARY KEY CHECK(singleton = 1), allow_script_write BOOLEAN NOT NULL DEFAULT FALSE, updated_at BIGINT NOT NULL
);
INSERT INTO system.global_author_notes VALUES ('__none__', '', '', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 0) ON CONFLICT DO NOTHING;
INSERT INTO system.global_author_note_settings VALUES (1, FALSE, 0) ON CONFLICT DO NOTHING;

DO $$
DECLARE
    audited_target TEXT[];
    schema_name TEXT;
    tbl_name TEXT;
BEGIN
    FOREACH audited_target SLICE 1 IN ARRAY ARRAY[
        ARRAY['system', 'global_author_notes'],
        ARRAY['system', 'global_author_note_settings'],
        ARRAY['system', 'settings'],
        ARRAY['system', 'setting_values'],
        ARRAY['system', 'plugin_custom_storage'],
        ARRAY['system', 'bot_presets'],
        ARRAY['system', 'module_records'],
        ARRAY['system', 'module_values'],
        ARRAY['system', 'personas'],
        ARRAY['system', 'modules'],
        ARRAY['system', 'plugins'],
        ARRAY['system', 'global_lorebooks'],
        ARRAY['system', 'global_lore_entries'],
        ARRAY['system', 'global_lore_cache_items'],
        ARRAY['system', 'translator_presets'],
        ARRAY['system', 'hotkeys'],
        ARRAY['system', 'custom_models'],
        ARRAY['system', 'custom_model_flags'],
        ARRAY['system', 'loadouts'],
        ARRAY['system', 'loadout_character_refs'],
        ARRAY['system', 'loadout_module_refs'],
        ARRAY['system', 'loadout_variables'],
        ARRAY['system', 'loadout_icons'],
        ARRAY['system', 'custom_sidebar_items'],
        ARRAY['system', 'ordered_text_settings'],
        ARRAY['system', 'ordered_number_settings'],
        ARRAY['system', 'string_map_settings'],
        ARRAY['system', 'bias_entries'],
        ARRAY['system', 'additional_parameters'],
        ARRAY['system', 'fallback_models'],
        ARRAY['system', 'openrouter_provider_rules'],
        ARRAY['character', 'characters'],
        ARRAY['character', 'attributes'],
        ARRAY['character', 'tags'],
        ARRAY['character', 'greetings'],
        ARRAY['character', 'biases'],
        ARRAY['character', 'emotions'],
        ARRAY['character', 'modules'],
        ARRAY['character', 'group_members'],
        ARRAY['character', 'chat_folders'],
        ARRAY['character', 'scripts'],
        ARRAY['character', 'sd_data'],
        ARRAY['character', 'assets'],
        ARRAY['character', 'lore_entries'],
        ARRAY['chat', 'chats'],
        ARRAY['chat', 'attributes'],
        ARRAY['chat', 'suggestions'],
        ARRAY['chat', 'modules'],
        ARRAY['chat', 'script_state'],
        ARRAY['chat', 'bookmarks'],
        ARRAY['chat', 'memory'],
        ARRAY['chat', 'lore_entries'],
        ARRAY['chat', 'messages'],
        ARRAY['chat', 'branches'],
        ARRAY['chat', 'active_branches'],
        ARRAY['chat', 'message_branch_links'],
        ARRAY['chat', 'message_attributes'],
        ARRAY['chat', 'message_generation'],
        ARRAY['chat', 'message_prompt_info'],
        ARRAY['chat', 'message_prompt_toggles'],
        ARRAY['chat', 'message_prompt_items'],
        ARRAY['cold', 'archives'],
        ARRAY['cold', 'archive_attributes'],
        ARRAY['cold', 'field_presence'],
        ARRAY['cold', 'character_tags'],
        ARRAY['cold', 'character_greetings'],
        ARRAY['cold', 'character_biases'],
        ARRAY['cold', 'character_emotions'],
        ARRAY['cold', 'character_modules'],
        ARRAY['cold', 'group_members'],
        ARRAY['cold', 'chat_folders'],
        ARRAY['cold', 'character_scripts'],
        ARRAY['cold', 'character_sd_data'],
        ARRAY['cold', 'character_assets'],
        ARRAY['cold', 'character_lore_entries'],
        ARRAY['cold', 'chats'],
        ARRAY['cold', 'chat_attributes'],
        ARRAY['cold', 'chat_suggestions'],
        ARRAY['cold', 'chat_modules'],
        ARRAY['cold', 'chat_script_state'],
        ARRAY['cold', 'chat_bookmarks'],
        ARRAY['cold', 'chat_memory'],
        ARRAY['cold', 'chat_lore_entries'],
        ARRAY['cold', 'messages'],
        ARRAY['cold', 'message_attributes'],
        ARRAY['cold', 'message_generation'],
        ARRAY['cold', 'message_prompt_info'],
        ARRAY['cold', 'message_prompt_toggles'],
        ARRAY['cold', 'message_prompt_items']
    ] LOOP
        schema_name := audited_target[1];
        tbl_name := audited_target[2];
        EXECUTE format('DROP TRIGGER IF EXISTS audit_change ON %I.%I', schema_name, tbl_name);
        EXECUTE format(
            'CREATE TRIGGER audit_change AFTER INSERT OR UPDATE OR DELETE ON %I.%I '
            'FOR EACH ROW EXECUTE FUNCTION system.record_row_change()',
            schema_name, tbl_name
        );
    END LOOP;
END $$;

-- Character writes run sequentially under the existing audit_change triggers.
CREATE OR REPLACE FUNCTION system.character_begin_revision(p_action TEXT)
RETURNS BIGINT LANGUAGE plpgsql AS $$
DECLARE v_storage BIGINT; v_revision BIGINT;
BEGIN
    UPDATE system.storage_meta SET revision = revision + 1, initialized = TRUE, updated_at = now()
    WHERE singleton RETURNING revision INTO v_storage;
    INSERT INTO system.revisions (storage_revision, database_initialized, scope, action)
    VALUES (v_storage, TRUE, 'database', p_action) RETURNING id INTO v_revision;
    PERFORM set_config('risu.revision_id', v_revision::TEXT, TRUE);
    RETURN v_storage;
END $$;

CREATE OR REPLACE FUNCTION system.character_relation_filter(p_table TEXT, p_column TEXT, p_value TEXT)
RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
    IF (p_table, p_column, p_value) IN (
        ('character.greetings', 'greeting_type', 'alternate'),
        ('character.greetings', 'greeting_type', 'group-only'),
        ('character.scripts', 'script_kind', 'custom'),
        ('character.scripts', 'script_kind', 'trigger'),
        ('character.assets', 'asset_source', 'additional'),
        ('character.assets', 'asset_source', 'character-card')) THEN
        RETURN format(' AND %I = %L', p_column, p_value);
    END IF;
    IF p_table IN ('character.greetings', 'character.scripts', 'character.assets')
        OR p_column IS NOT NULL OR p_value IS NOT NULL THEN
        RAISE EXCEPTION 'Unsupported character discriminator: %.% = %', p_table, p_column, p_value;
    END IF;
    RETURN '';
END $$;

CREATE OR REPLACE FUNCTION system.character_relation_rows(
    p_id TEXT, p_column TEXT, p_value TEXT, p_rows JSONB)
RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
    RETURN (SELECT coalesce(jsonb_agg(item || jsonb_build_object('character_id', p_id) ||
        CASE WHEN p_column IS NULL THEN '{}'::JSONB ELSE jsonb_build_object(p_column, p_value) END), '[]'::JSONB)
        FROM jsonb_array_elements(p_rows) AS r(item));
END $$;

CREATE OR REPLACE FUNCTION system.character_position_assets(p_id TEXT, p_source TEXT, p_rows JSONB)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE v_offset INTEGER;
BEGIN
    SELECT coalesce(max(position), -1) + 1 INTO v_offset FROM character.assets
    WHERE character_id = p_id AND asset_source <> p_source;
    RETURN (SELECT coalesce(jsonb_agg(jsonb_set(item, '{position}',
        to_jsonb((item->>'position')::INTEGER + v_offset))), '[]'::JSONB)
        FROM jsonb_array_elements(p_rows) AS r(item));
END $$;

CREATE OR REPLACE FUNCTION system.character_replace_relation(
    p_id TEXT, p_table TEXT, p_column TEXT, p_value TEXT, p_rows JSONB)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE v_table TEXT; v_filter TEXT;
BEGIN
    IF p_table IS NULL OR NOT (p_table = ANY (ARRAY[
        'character.biases', 'character.tags', 'character.greetings',
        'character.emotions', 'character.modules', 'character.scripts',
        'character.sd_data', 'character.assets', 'character.lore_entries'])) THEN
        RAISE EXCEPTION 'Unsupported character relation: %', p_table;
    END IF;
    v_table := split_part(p_table, '.', 2);
    v_filter := system.character_relation_filter(p_table, p_column, p_value);
    EXECUTE format('DELETE FROM %I.%I WHERE character_id = $1%s', 'character', v_table, v_filter) USING p_id;
    p_rows := system.character_relation_rows(p_id, p_column, p_value, p_rows);
    IF v_table = 'assets' THEN
        p_rows := system.character_position_assets(p_id, p_value, p_rows);
    END IF;
    EXECUTE format('INSERT INTO %I.%I SELECT * FROM jsonb_populate_recordset(NULL::%I.%I, $1)',
        'character', v_table, 'character', v_table) USING p_rows;
END $$;

CREATE OR REPLACE FUNCTION system.character_prepare_assets(p_id TEXT, p_relations JSONB)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_relations) AS r(item)
        WHERE item->>'table' = 'character.assets' AND item->'discriminator'->>1 = 'additional')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_relations) AS r(item)
        WHERE item->>'table' = 'character.assets' AND item->'discriminator'->>1 = 'character-card') THEN
        DELETE FROM character.assets WHERE character_id = p_id;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION system.character_apply_relations(p_id TEXT, p_relations JSONB)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE v_relation JSONB;
BEGIN
    PERFORM system.character_prepare_assets(p_id, p_relations);
    FOR v_relation IN SELECT item FROM jsonb_array_elements(p_relations) WITH ORDINALITY AS r(item, ord)
        ORDER BY CASE WHEN item->>'key' = 'additionalAssets' THEN 0 ELSE 1 END, ord LOOP
        PERFORM system.character_replace_relation(p_id, v_relation->>'table',
            v_relation->'discriminator'->>0, v_relation->'discriminator'->>1, v_relation->'rows');
    END LOOP;
END $$;

CREATE OR REPLACE FUNCTION system.character_core_assignments(p_core JSONB)
RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE v_columns TEXT[] := ARRAY[
    'name', 'image', 'first_message', 'description', 'notes', 'creator_notes',
    'system_prompt', 'post_history_instructions', 'personality', 'scenario',
    'example_message', 'creator', 'character_version', 'nickname', 'view_screen',
    'first_message_index', 'utility_bot', 'is_private', 'realm_id', 'license',
    'default_variables', 'additional_text', 'translator_note', 'background_html',
    'background_css', 'creation_time', 'modification_time', 'last_interaction_time', 'trash_time'];
BEGIN
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_core) AS keys(key) WHERE NOT (key = ANY (v_columns))) THEN
        RAISE EXCEPTION 'Unsupported character core column';
    END IF;
    RETURN (SELECT coalesce(string_agg(format('%1$I = src.%1$I', key), ', ') || ', ', '') || 'updated_at = now()'
        FROM jsonb_object_keys(p_core) AS keys(key));
END $$;

CREATE OR REPLACE FUNCTION system.character_apply_core(p_id TEXT, p_core JSONB)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE v_set TEXT := system.character_core_assignments(p_core);
BEGIN
    EXECUTE format('UPDATE %I.%I AS c SET %s FROM jsonb_populate_record(NULL::%I.%I, $2) src WHERE c.id = $1',
        'character', 'characters', v_set, 'character', 'characters') USING p_id, p_core;
END $$;

CREATE OR REPLACE FUNCTION system.character_replace_attributes(p_id TEXT, p_attrs JSONB, p_keys TEXT[])
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM character.attributes WHERE character_id = p_id AND key = ANY (p_keys);
    INSERT INTO character.attributes (character_id, key, value)
    SELECT p_id, item->>'key', item->'value' FROM jsonb_array_elements(p_attrs) AS r(item);
END $$;

CREATE OR REPLACE FUNCTION system.character_apply_update(
    p_id TEXT, p_core JSONB, p_relations JSONB, p_attrs JSONB, p_attr_keys TEXT[])
RETURNS TABLE(updated INTEGER, storage_revision BIGINT) LANGUAGE plpgsql AS $$
DECLARE v_storage BIGINT; v_previous TEXT := current_setting('risu.revision_id', TRUE);
BEGIN
    PERFORM 1 FROM character.characters AS c WHERE c.id = p_id AND c.kind = 'character' FOR UPDATE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 0, NULL::BIGINT;
        RETURN;
    END IF;
    v_storage := system.character_begin_revision('character:update');
    PERFORM system.character_apply_core(p_id, p_core);
    PERFORM system.character_apply_relations(p_id, p_relations);
    PERFORM system.character_replace_attributes(p_id, p_attrs, p_attr_keys);
    PERFORM set_config('risu.revision_id', coalesce(v_previous, ''), TRUE);
    RETURN QUERY SELECT 1, v_storage;
END $$;

CREATE OR REPLACE FUNCTION system.character_apply_create(p_name JSONB)
RETURNS TABLE(id TEXT, storage_revision BIGINT) LANGUAGE plpgsql AS $$
DECLARE v_id TEXT := pg_catalog.gen_random_uuid()::TEXT; v_storage BIGINT;
    v_previous TEXT := current_setting('risu.revision_id', TRUE);
BEGIN
    v_storage := system.character_begin_revision('character:create');
    INSERT INTO character.characters (id, position, kind, name)
    SELECT v_id, coalesce(max(c.position), -1) + 1, 'character',
        CASE WHEN jsonb_typeof(p_name) = 'string' THEN p_name #>> '{}' ELSE '' END
    FROM character.characters AS c;
    IF jsonb_typeof(p_name) <> 'string' THEN
        INSERT INTO character.attributes (character_id, key, value) VALUES (v_id, 'name', p_name);
    END IF;
    PERFORM set_config('risu.revision_id', coalesce(v_previous, ''), TRUE);
    RETURN QUERY SELECT v_id, v_storage;
END $$;

CREATE OR REPLACE FUNCTION system.character_apply_create(p_name JSONB, p_id JSONB)
RETURNS TABLE(id TEXT, storage_revision BIGINT) LANGUAGE plpgsql AS $$
DECLARE v_id TEXT; v_storage BIGINT;
    v_previous TEXT := current_setting('risu.revision_id', TRUE);
BEGIN
    v_id := CASE
        WHEN p_id IS NOT NULL AND jsonb_typeof(p_id) = 'string' AND p_id #>> '{}' <> ''
        THEN p_id #>> '{}'
        ELSE pg_catalog.gen_random_uuid()::TEXT
    END;
    v_storage := system.character_begin_revision('character:create');
    INSERT INTO character.characters (id, position, kind, name)
    SELECT v_id, coalesce(max(c.position), -1) + 1, 'character',
        CASE WHEN jsonb_typeof(p_name) = 'string' THEN p_name #>> '{}' ELSE '' END
    FROM character.characters AS c;
    IF jsonb_typeof(p_name) <> 'string' THEN
        INSERT INTO character.attributes (character_id, key, value) VALUES (v_id, 'name', p_name);
    END IF;
    PERFORM set_config('risu.revision_id', coalesce(v_previous, ''), TRUE);
    RETURN QUERY SELECT v_id, v_storage;
END $$;

CREATE OR REPLACE FUNCTION system.group_apply_create(p_name JSONB, p_id JSONB)
RETURNS TABLE(id TEXT, storage_revision BIGINT) LANGUAGE plpgsql AS $$
DECLARE v_id TEXT; v_storage BIGINT;
    v_previous TEXT := current_setting('risu.revision_id', TRUE);
BEGIN
    v_id := CASE
        WHEN p_id IS NOT NULL AND jsonb_typeof(p_id) = 'string' AND p_id #>> '{}' <> ''
        THEN p_id #>> '{}'
        ELSE pg_catalog.gen_random_uuid()::TEXT
    END;
    v_storage := system.character_begin_revision('group:create');
    INSERT INTO character.characters (id, position, kind, name)
    SELECT v_id, coalesce(max(c.position), -1) + 1, 'group',
        CASE WHEN jsonb_typeof(p_name) = 'string' THEN p_name #>> '{}' ELSE '' END
    FROM character.characters AS c;
    IF jsonb_typeof(p_name) <> 'string' THEN
        INSERT INTO character.attributes (character_id, key, value) VALUES (v_id, 'name', p_name);
    END IF;
    PERFORM set_config('risu.revision_id', coalesce(v_previous, ''), TRUE);
    RETURN QUERY SELECT v_id, v_storage;
END $$;

-- Restore queue. A portable backup arrives as a stream of self-describing
-- records; they are staged here so the apply step never holds the whole backup
-- in memory, and a failed apply can resume from the oldest staged record.
-- 복원 큐입니다. 포터블 백업은 자기 서술적 레코드 스트림으로 도착하므로 여기에
-- 스테이징합니다. 그래야 적용 단계가 백업 전체를 메모리에 들지 않고, 실패한
-- 적용이 가장 오래된 스테이징 레코드부터 재개할 수 있습니다.
CREATE TABLE IF NOT EXISTS system.restore_queue (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    source_revision BIGINT NOT NULL DEFAULT 0,
    total_records BIGINT NOT NULL DEFAULT 0,
    appended_records BIGINT NOT NULL DEFAULT 0,
    declared_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS system.restore_records (
    sequence_no BIGSERIAL PRIMARY KEY,
    payload JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS restore_records_sequence_idx
ON system.restore_records (sequence_no);
