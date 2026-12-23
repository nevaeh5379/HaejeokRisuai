// Auto-generated from drivers/postgres/schema.sql.
// Keeps SQLite table mapping, column kinds, primary keys, and bind limits in lockstep with PostgreSQL.

/**
 * Ordered column lists for `system`, `character`, and `chat` tables before `cold.*`.
 * `cold.*` 이전의 `system`, `character`, `chat` 테이블 정렬 컬럼 목록.
 */
export const CORE_TABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  "system.storage_meta": [
    "singleton",
    "schema_version",
    "schema_layout",
    "revision",
    "initialized",
    "updated_at"
  ],
  "system.asset_catalog_state": [
    "singleton",
    "initialized",
    "source_id",
    "synced_at"
  ],
  "system.asset_catalog": [
    "asset_key",
    "size_bytes",
    "etag",
    "updated_at"
  ],
  "system.revisions": [
    "id",
    "storage_revision",
    "database_initialized",
    "scope",
    "action",
    "restored_from_revision",
    "created_at"
  ],
  "system.audit_log": [
    "sequence",
    "revision_id",
    "table_name",
    "operation",
    "before_row",
    "after_row",
    "recorded_at"
  ],
  "system.settings": [
    "key",
    "text_val",
    "num_val",
    "bool_val",
    "updated_at"
  ],
  "system.setting_values": [
    "setting_key",
    "node_id",
    "parent_node_id",
    "member_key",
    "encoded_member_key",
    "position",
    "value_type",
    "text_value",
    "encoded_text_value",
    "number_value",
    "boolean_value"
  ],
  "system.module_records": [
    "module_id",
    "position",
    "updated_at"
  ],
  "system.module_values": [
    "module_id",
    "node_id",
    "parent_node_id",
    "member_key",
    "encoded_member_key",
    "position",
    "value_type",
    "text_value",
    "encoded_text_value",
    "number_value",
    "boolean_value"
  ],
  "system.plugin_records": [
    "plugin_id",
    "position",
    "name",
    "display_name",
    "api_version",
    "plugin_version",
    "update_url",
    "enabled",
    "updated_at"
  ],
  "system.plugin_scripts": [
    "plugin_id",
    "script",
    "updated_at"
  ],
  "system.plugin_values": [
    "plugin_id",
    "node_id",
    "parent_node_id",
    "member_key",
    "encoded_member_key",
    "position",
    "value_type",
    "text_value",
    "encoded_text_value",
    "number_value",
    "boolean_value"
  ],
  "system.plugin_custom_storage": [
    "key",
    "value",
    "updated_at"
  ],
  "system.bot_presets": [
    "preset_id",
    "position",
    "name",
    "image",
    "api_type",
    "ai_model",
    "data",
    "content_hash",
    "updated_at"
  ],
  "system.personas": [
    "setting_key",
    "position",
    "persona_id",
    "name",
    "prompt",
    "icon",
    "large_portrait",
    "note",
    "embedded_module_id"
  ],
  "system.modules": [
    "setting_key",
    "position",
    "module_id",
    "name",
    "description",
    "cjs",
    "low_level_access",
    "hide_icon",
    "background_embedding",
    "namespace",
    "custom_toggle",
    "mcp_url",
    "icon"
  ],
  "system.plugins": [
    "setting_key",
    "position",
    "name",
    "display_name",
    "script",
    "api_version",
    "plugin_version",
    "update_url",
    "enabled"
  ],
  "system.global_lorebooks": [
    "setting_key",
    "position",
    "name"
  ],
  "system.global_lore_entries": [
    "setting_key",
    "book_position",
    "position",
    "lore_id",
    "primary_key",
    "secondary_key",
    "insert_order",
    "comment",
    "content",
    "mode",
    "always_active",
    "selective",
    "case_sensitive",
    "activation_percent",
    "use_regex",
    "book_version",
    "folder",
    "cache_key"
  ],
  "system.global_lore_cache_items": [
    "setting_key",
    "book_position",
    "lore_position",
    "position",
    "value"
  ],
  "system.translator_presets": [
    "setting_key",
    "position",
    "name",
    "prompt",
    "max_response"
  ],
  "system.hotkeys": [
    "setting_key",
    "position",
    "key",
    "control",
    "shift",
    "alt",
    "action"
  ],
  "system.custom_models": [
    "setting_key",
    "position",
    "id",
    "internal_id",
    "url",
    "format",
    "tokenizer",
    "api_key",
    "name",
    "params"
  ],
  "system.custom_model_flags": [
    "setting_key",
    "model_position",
    "position",
    "flag"
  ],
  "system.loadouts": [
    "setting_key",
    "position",
    "id",
    "name",
    "last_used",
    "favorite",
    "preset_name",
    "persona_id",
    "icons_present"
  ],
  "system.loadout_character_refs": [
    "setting_key",
    "loadout_position",
    "position",
    "character_id"
  ],
  "system.loadout_module_refs": [
    "setting_key",
    "loadout_position",
    "position",
    "module_id"
  ],
  "system.loadout_variables": [
    "setting_key",
    "loadout_position",
    "key",
    "value"
  ],
  "system.loadout_icons": [
    "setting_key",
    "loadout_position",
    "position",
    "asset_id"
  ],
  "system.custom_sidebar_items": [
    "setting_key",
    "position",
    "id",
    "item_type",
    "subtype",
    "label"
  ],
  "system.ordered_text_settings": [
    "setting_key",
    "position",
    "value"
  ],
  "system.ordered_number_settings": [
    "setting_key",
    "position",
    "value"
  ],
  "system.string_map_settings": [
    "setting_key",
    "key",
    "value"
  ],
  "system.bias_entries": [
    "setting_key",
    "position",
    "phrase",
    "bias"
  ],
  "system.additional_parameters": [
    "setting_key",
    "position",
    "key",
    "value"
  ],
  "system.fallback_models": [
    "setting_key",
    "category",
    "position",
    "model"
  ],
  "system.openrouter_provider_rules": [
    "setting_key",
    "rule_type",
    "position",
    "provider"
  ],
  "character.characters": [
    "id",
    "position",
    "kind",
    "name",
    "image",
    "first_message",
    "description",
    "notes",
    "creator_notes",
    "system_prompt",
    "post_history_instructions",
    "personality",
    "scenario",
    "example_message",
    "creator",
    "character_version",
    "nickname",
    "view_screen",
    "chat_page",
    "first_message_index",
    "utility_bot",
    "is_private",
    "realm_id",
    "license",
    "default_variables",
    "additional_text",
    "translator_note",
    "background_html",
    "background_css",
    "creation_time",
    "modification_time",
    "last_interaction_time",
    "trash_time",
    "updated_at"
  ],
  "character.attributes": [
    "character_id",
    "key",
    "value"
  ],
  "character.tags": [
    "character_id",
    "position",
    "tag"
  ],
  "character.greetings": [
    "character_id",
    "greeting_type",
    "position",
    "content"
  ],
  "character.biases": [
    "character_id",
    "position",
    "phrase",
    "bias"
  ],
  "character.emotions": [
    "character_id",
    "position",
    "emotion",
    "asset"
  ],
  "character.modules": [
    "character_id",
    "position",
    "module_id"
  ],
  "character.group_members": [
    "group_id",
    "position",
    "character_id",
    "talk_weight",
    "active"
  ],
  "character.chat_folders": [
    "character_id",
    "position",
    "folder_id",
    "name",
    "color",
    "folded"
  ],
  "character.scripts": [
    "character_id",
    "script_kind",
    "position",
    "comment",
    "input_text",
    "output_text",
    "script_type",
    "flag",
    "able_flag",
    "trigger_payload"
  ],
  "character.sd_data": [
    "character_id",
    "position",
    "key",
    "value"
  ],
  "character.assets": [
    "character_id",
    "position",
    "asset_source",
    "asset_type",
    "uri",
    "name",
    "extension",
    "extra_value"
  ],
  "character.lore_entries": [
    "character_id",
    "position",
    "lore_id",
    "primary_key",
    "secondary_key",
    "insert_order",
    "comment",
    "content",
    "mode",
    "always_active",
    "selective",
    "case_sensitive",
    "activation_percent",
    "use_regex",
    "book_version",
    "folder",
    "cache_payload"
  ],
  "chat.chats": [
    "id",
    "character_id",
    "position",
    "name",
    "note",
    "sd_data",
    "supa_memory_data",
    "last_memory",
    "is_streaming",
    "streaming_optimization_mode",
    "bound_persona_id",
    "first_message_index",
    "folder_id",
    "last_message_time",
    "updated_at"
  ],
  "chat.attributes": [
    "chat_id",
    "key",
    "value"
  ],
  "chat.suggestions": [
    "chat_id",
    "position",
    "content"
  ],
  "chat.modules": [
    "chat_id",
    "position",
    "module_id"
  ],
  "chat.script_state": [
    "chat_id",
    "key",
    "value_type",
    "text_value",
    "number_value",
    "boolean_value"
  ],
  "chat.bookmarks": [
    "chat_id",
    "position",
    "message_id",
    "name"
  ],
  "chat.memory": [
    "chat_id",
    "memory_type",
    "payload"
  ],
  "chat.lore_entries": [
    "chat_id",
    "position",
    "lore_id",
    "primary_key",
    "secondary_key",
    "insert_order",
    "comment",
    "content",
    "mode",
    "always_active",
    "selective",
    "case_sensitive",
    "activation_percent",
    "use_regex",
    "book_version",
    "folder",
    "cache_payload"
  ],
  "chat.messages": [
    "chat_id",
    "id",
    "position",
    "role",
    "content_text",
    "content_binary",
    "saying_character_id",
    "sent_time",
    "sender_name",
    "other_user",
    "disabled_scope",
    "is_comment",
    "updated_at"
  ],
  "chat.branches": [
    "chat_id",
    "id",
    "parent_branch_id",
    "fork_message_id",
    "head_message_id",
    "reason",
    "created_at"
  ],
  "chat.active_branches": [
    "chat_id",
    "branch_id"
  ],
  "chat.message_branch_links": [
    "chat_id",
    "message_id",
    "parent_message_id",
    "origin_branch_id"
  ],
  "chat.message_attributes": [
    "chat_id",
    "message_id",
    "key",
    "value"
  ],
  "chat.message_generation": [
    "chat_id",
    "message_id",
    "model",
    "generation_id",
    "input_tokens",
    "output_tokens",
    "max_context",
    "stage1_time",
    "stage2_time",
    "stage3_time",
    "stage4_time"
  ],
  "chat.message_prompt_info": [
    "chat_id",
    "message_id",
    "prompt_name"
  ],
  "chat.message_prompt_toggles": [
    "chat_id",
    "message_id",
    "position",
    "toggle_key",
    "toggle_value"
  ],
  "chat.message_prompt_items": [
    "chat_id",
    "message_id",
    "position",
    "payload"
  ]
};

/**
 * Ordered column lists for trailing `system` extension tables.
 * 뒤쪽에 추가된 `system` 확장 테이블의 정렬 컬럼 목록.
 */
export const SYSTEM_EXTENSION_TABLE_COLUMNS: Readonly<
  Record<string, readonly string[]>
> = {
  "system.global_author_notes": [
    "id",
    "name",
    "content",
    "content_hash",
    "updated_at"
  ],
  "system.global_author_note_settings": [
    "singleton",
    "allow_script_write",
    "updated_at"
  ],
  "system.restore_queue": [
    "singleton",
    "source_revision",
    "total_records",
    "appended_records",
    "declared_at"
  ],
  "system.restore_records": [
    "sequence_no",
    "payload"
  ]
};
