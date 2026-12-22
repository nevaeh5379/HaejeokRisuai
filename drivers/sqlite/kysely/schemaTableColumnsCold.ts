// Auto-generated from drivers/postgres/schema.sql.
// Keeps SQLite table mapping, column kinds, primary keys, and bind limits in lockstep with PostgreSQL.

/**
 * Ordered column lists for `cold.*` archive tables.
 * `cold.*` 아카이브 테이블의 정렬 컬럼 목록.
 */
export const COLD_TABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  "cold.archives": [
    "id",
    "kind",
    "owner_character_id",
    "character_kind",
    "character_name",
    "character_image",
    "character_first_message",
    "character_description",
    "character_notes",
    "character_creator_notes",
    "character_system_prompt",
    "character_post_history_instructions",
    "character_personality",
    "character_scenario",
    "character_example_message",
    "character_creator",
    "character_version",
    "character_nickname",
    "character_view_screen",
    "character_chat_page",
    "character_first_message_index",
    "character_utility_bot",
    "character_is_private",
    "character_realm_id",
    "character_license",
    "character_default_variables",
    "character_additional_text",
    "character_translator_note",
    "character_background_html",
    "character_background_css",
    "character_creation_time",
    "character_modification_time",
    "character_last_interaction_time",
    "character_trash_time",
    "revision",
    "created_at",
    "updated_at"
  ],
  "cold.archive_attributes": [
    "archive_id",
    "key",
    "value"
  ],
  "cold.field_presence": [
    "archive_id",
    "entity_type",
    "chat_position",
    "entity_position",
    "field_name"
  ],
  "cold.character_tags": [
    "archive_id",
    "position",
    "tag"
  ],
  "cold.character_greetings": [
    "archive_id",
    "greeting_type",
    "position",
    "content"
  ],
  "cold.character_biases": [
    "archive_id",
    "position",
    "phrase",
    "bias"
  ],
  "cold.character_emotions": [
    "archive_id",
    "position",
    "emotion",
    "asset"
  ],
  "cold.character_modules": [
    "archive_id",
    "position",
    "module_id"
  ],
  "cold.group_members": [
    "archive_id",
    "position",
    "character_id",
    "talk_weight",
    "active"
  ],
  "cold.chat_folders": [
    "archive_id",
    "position",
    "folder_id",
    "name",
    "color",
    "folded"
  ],
  "cold.character_scripts": [
    "archive_id",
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
  "cold.character_sd_data": [
    "archive_id",
    "position",
    "key",
    "value"
  ],
  "cold.character_assets": [
    "archive_id",
    "position",
    "asset_source",
    "asset_type",
    "uri",
    "name",
    "extension",
    "extra_value"
  ],
  "cold.character_lore_entries": [
    "archive_id",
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
  "cold.chats": [
    "archive_id",
    "position",
    "original_chat_id",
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
    "last_message_time"
  ],
  "cold.chat_attributes": [
    "archive_id",
    "chat_position",
    "key",
    "value"
  ],
  "cold.chat_suggestions": [
    "archive_id",
    "chat_position",
    "position",
    "content"
  ],
  "cold.chat_modules": [
    "archive_id",
    "chat_position",
    "position",
    "module_id"
  ],
  "cold.chat_script_state": [
    "archive_id",
    "chat_position",
    "key",
    "value_type",
    "text_value",
    "number_value",
    "boolean_value"
  ],
  "cold.chat_bookmarks": [
    "archive_id",
    "chat_position",
    "position",
    "message_id",
    "name"
  ],
  "cold.chat_memory": [
    "archive_id",
    "chat_position",
    "memory_type",
    "payload"
  ],
  "cold.chat_lore_entries": [
    "archive_id",
    "chat_position",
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
  "cold.messages": [
    "archive_id",
    "chat_position",
    "position",
    "original_message_id",
    "role",
    "content_text",
    "content_binary",
    "saying_character_id",
    "sent_time",
    "sender_name",
    "other_user",
    "disabled_scope",
    "is_comment"
  ],
  "cold.message_attributes": [
    "archive_id",
    "chat_position",
    "message_position",
    "key",
    "value"
  ],
  "cold.message_generation": [
    "archive_id",
    "chat_position",
    "message_position",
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
  "cold.message_prompt_info": [
    "archive_id",
    "chat_position",
    "message_position",
    "prompt_name"
  ],
  "cold.message_prompt_toggles": [
    "archive_id",
    "chat_position",
    "message_position",
    "position",
    "toggle_key",
    "toggle_value"
  ],
  "cold.message_prompt_items": [
    "archive_id",
    "chat_position",
    "message_position",
    "position",
    "payload"
  ],
  "cold.legacy_imports": [
    "id",
    "imported_at"
  ]
};
