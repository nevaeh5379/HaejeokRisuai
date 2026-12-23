// Auto-generated from drivers/postgres/schema.sql.
// Keeps SQLite table mapping, column kinds, primary keys, and bind limits in lockstep with PostgreSQL.

/**
 * Primary key columns for every qualified table.
 * 모든 정규화된 테이블의 기본 키 컬럼 목록.
 */
export const TABLE_PRIMARY_KEYS: Readonly<Record<string, readonly string[]>> = {
  "system.storage_meta": [
    "singleton"
  ],
  "system.asset_catalog_state": [
    "singleton"
  ],
  "system.asset_catalog": [
    "asset_key"
  ],
  "system.revisions": [
    "id"
  ],
  "system.audit_log": [
    "sequence"
  ],
  "system.settings": [
    "key"
  ],
  "system.setting_values": [
    "setting_key",
    "node_id"
  ],
  "system.module_records": [
    "module_id"
  ],
  "system.module_values": [
    "module_id",
    "node_id"
  ],
  "system.plugin_records": [
    "plugin_id"
  ],
  "system.plugin_scripts": [
    "plugin_id"
  ],
  "system.plugin_values": [
    "plugin_id",
    "node_id"
  ],
  "system.plugin_custom_storage": [
    "key"
  ],
  "system.bot_presets": [
    "preset_id"
  ],
  "system.personas": [
    "setting_key",
    "position"
  ],
  "system.modules": [
    "setting_key",
    "position"
  ],
  "system.plugins": [
    "setting_key",
    "position"
  ],
  "system.global_lorebooks": [
    "setting_key",
    "position"
  ],
  "system.global_lore_entries": [
    "setting_key",
    "book_position",
    "position"
  ],
  "system.global_lore_cache_items": [
    "setting_key",
    "book_position",
    "lore_position",
    "position"
  ],
  "system.translator_presets": [
    "setting_key",
    "position"
  ],
  "system.hotkeys": [
    "setting_key",
    "position"
  ],
  "system.custom_models": [
    "setting_key",
    "position"
  ],
  "system.custom_model_flags": [
    "setting_key",
    "model_position",
    "position"
  ],
  "system.loadouts": [
    "setting_key",
    "position"
  ],
  "system.loadout_character_refs": [
    "setting_key",
    "loadout_position",
    "position"
  ],
  "system.loadout_module_refs": [
    "setting_key",
    "loadout_position",
    "position"
  ],
  "system.loadout_variables": [
    "setting_key",
    "loadout_position",
    "key"
  ],
  "system.loadout_icons": [
    "setting_key",
    "loadout_position",
    "position"
  ],
  "system.custom_sidebar_items": [
    "setting_key",
    "position"
  ],
  "system.ordered_text_settings": [
    "setting_key",
    "position"
  ],
  "system.ordered_number_settings": [
    "setting_key",
    "position"
  ],
  "system.string_map_settings": [
    "setting_key",
    "key"
  ],
  "system.bias_entries": [
    "setting_key",
    "position"
  ],
  "system.additional_parameters": [
    "setting_key",
    "position"
  ],
  "system.fallback_models": [
    "setting_key",
    "category",
    "position"
  ],
  "system.openrouter_provider_rules": [
    "setting_key",
    "rule_type",
    "position"
  ],
  "character.characters": [
    "id"
  ],
  "character.attributes": [
    "character_id",
    "key"
  ],
  "character.tags": [
    "character_id",
    "position"
  ],
  "character.greetings": [
    "character_id",
    "greeting_type",
    "position"
  ],
  "character.biases": [
    "character_id",
    "position"
  ],
  "character.emotions": [
    "character_id",
    "position"
  ],
  "character.modules": [
    "character_id",
    "position"
  ],
  "character.group_members": [
    "group_id",
    "position"
  ],
  "character.chat_folders": [
    "character_id",
    "position"
  ],
  "character.scripts": [
    "character_id",
    "script_kind",
    "position"
  ],
  "character.sd_data": [
    "character_id",
    "position"
  ],
  "character.assets": [
    "character_id",
    "position"
  ],
  "character.lore_entries": [
    "character_id",
    "position"
  ],
  "chat.chats": [
    "id"
  ],
  "chat.attributes": [
    "chat_id",
    "key"
  ],
  "chat.suggestions": [
    "chat_id",
    "position"
  ],
  "chat.modules": [
    "chat_id",
    "position"
  ],
  "chat.script_state": [
    "chat_id",
    "key"
  ],
  "chat.bookmarks": [
    "chat_id",
    "position"
  ],
  "chat.memory": [
    "chat_id",
    "memory_type"
  ],
  "chat.lore_entries": [
    "chat_id",
    "position"
  ],
  "chat.messages": [
    "chat_id",
    "id"
  ],
  "chat.branches": [
    "chat_id",
    "id"
  ],
  "chat.active_branches": [
    "chat_id"
  ],
  "chat.message_branch_links": [
    "chat_id",
    "message_id"
  ],
  "chat.message_attributes": [
    "chat_id",
    "message_id",
    "key"
  ],
  "chat.message_generation": [
    "chat_id",
    "message_id"
  ],
  "chat.message_prompt_info": [
    "chat_id",
    "message_id"
  ],
  "chat.message_prompt_toggles": [
    "chat_id",
    "message_id",
    "position"
  ],
  "chat.message_prompt_items": [
    "chat_id",
    "message_id",
    "position"
  ],
  "cold.archives": [
    "id"
  ],
  "cold.archive_attributes": [
    "archive_id",
    "key"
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
    "position"
  ],
  "cold.character_greetings": [
    "archive_id",
    "greeting_type",
    "position"
  ],
  "cold.character_biases": [
    "archive_id",
    "position"
  ],
  "cold.character_emotions": [
    "archive_id",
    "position"
  ],
  "cold.character_modules": [
    "archive_id",
    "position"
  ],
  "cold.group_members": [
    "archive_id",
    "position"
  ],
  "cold.chat_folders": [
    "archive_id",
    "position"
  ],
  "cold.character_scripts": [
    "archive_id",
    "script_kind",
    "position"
  ],
  "cold.character_sd_data": [
    "archive_id",
    "position"
  ],
  "cold.character_assets": [
    "archive_id",
    "position"
  ],
  "cold.character_lore_entries": [
    "archive_id",
    "position"
  ],
  "cold.chats": [
    "archive_id",
    "position"
  ],
  "cold.chat_attributes": [
    "archive_id",
    "chat_position",
    "key"
  ],
  "cold.chat_suggestions": [
    "archive_id",
    "chat_position",
    "position"
  ],
  "cold.chat_modules": [
    "archive_id",
    "chat_position",
    "position"
  ],
  "cold.chat_script_state": [
    "archive_id",
    "chat_position",
    "key"
  ],
  "cold.chat_bookmarks": [
    "archive_id",
    "chat_position",
    "position"
  ],
  "cold.chat_memory": [
    "archive_id",
    "chat_position",
    "memory_type"
  ],
  "cold.chat_lore_entries": [
    "archive_id",
    "chat_position",
    "position"
  ],
  "cold.messages": [
    "archive_id",
    "chat_position",
    "position"
  ],
  "cold.message_attributes": [
    "archive_id",
    "chat_position",
    "message_position",
    "key"
  ],
  "cold.message_generation": [
    "archive_id",
    "chat_position",
    "message_position"
  ],
  "cold.message_prompt_info": [
    "archive_id",
    "chat_position",
    "message_position"
  ],
  "cold.message_prompt_toggles": [
    "archive_id",
    "chat_position",
    "message_position",
    "position"
  ],
  "cold.message_prompt_items": [
    "archive_id",
    "chat_position",
    "message_position",
    "position"
  ],
  "cold.legacy_imports": [
    "id"
  ],
  "system.global_author_notes": [
    "id"
  ],
  "system.global_author_note_settings": [
    "singleton"
  ],
  "system.restore_queue": [
    "singleton"
  ],
  "system.restore_records": [
    "sequence_no"
  ]
};
