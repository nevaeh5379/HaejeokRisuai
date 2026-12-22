// Auto-generated from drivers/postgres/schema.sql.
// Keeps SQLite table mapping, column kinds, primary keys, and bind limits in lockstep with PostgreSQL.


export { TABLE_PRIMARY_KEYS } from "./schemaPrimaryKeys.ts";
import { COLD_TABLE_COLUMNS } from "./schemaTableColumnsCold.ts";
import {
  CORE_TABLE_COLUMNS,
  SYSTEM_EXTENSION_TABLE_COLUMNS,
} from "./schemaTableColumnsCore.ts";
/**
 * Runtime column coercion kind applied at the SQLite Kysely boundary.
 * SQLite Kysely 경계에서 적용되는 런타임 컬럼 변환 종류.
 */
export type RelationalColumnKind = "boolean" | "json" | "binary";

/**
 * All 100 qualified `schema.table` names in the shared `relational-schema-v3` layout.
 * 공유 `relational-schema-v3` 레이아웃의 정규화된 `schema.table` 이름 100개 전체 목록.
 */
export const QUALIFIED_TABLES = [
  "system.storage_meta",
  "system.asset_catalog_state",
  "system.asset_catalog",
  "system.revisions",
  "system.audit_log",
  "system.settings",
  "system.setting_values",
  "system.module_records",
  "system.module_values",
  "system.plugin_records",
  "system.plugin_scripts",
  "system.plugin_values",
  "system.plugin_custom_storage",
  "system.bot_presets",
  "system.personas",
  "system.modules",
  "system.plugins",
  "system.global_lorebooks",
  "system.global_lore_entries",
  "system.global_lore_cache_items",
  "system.translator_presets",
  "system.hotkeys",
  "system.custom_models",
  "system.custom_model_flags",
  "system.loadouts",
  "system.loadout_character_refs",
  "system.loadout_module_refs",
  "system.loadout_variables",
  "system.loadout_icons",
  "system.custom_sidebar_items",
  "system.ordered_text_settings",
  "system.ordered_number_settings",
  "system.string_map_settings",
  "system.bias_entries",
  "system.additional_parameters",
  "system.fallback_models",
  "system.openrouter_provider_rules",
  "character.characters",
  "character.attributes",
  "character.tags",
  "character.greetings",
  "character.biases",
  "character.emotions",
  "character.modules",
  "character.group_members",
  "character.chat_folders",
  "character.scripts",
  "character.sd_data",
  "character.assets",
  "character.lore_entries",
  "chat.chats",
  "chat.attributes",
  "chat.suggestions",
  "chat.modules",
  "chat.script_state",
  "chat.bookmarks",
  "chat.memory",
  "chat.lore_entries",
  "chat.messages",
  "chat.branches",
  "chat.active_branches",
  "chat.message_branch_links",
  "chat.message_attributes",
  "chat.message_generation",
  "chat.message_prompt_info",
  "chat.message_prompt_toggles",
  "chat.message_prompt_items",
  "cold.archives",
  "cold.archive_attributes",
  "cold.field_presence",
  "cold.character_tags",
  "cold.character_greetings",
  "cold.character_biases",
  "cold.character_emotions",
  "cold.character_modules",
  "cold.group_members",
  "cold.chat_folders",
  "cold.character_scripts",
  "cold.character_sd_data",
  "cold.character_assets",
  "cold.character_lore_entries",
  "cold.chats",
  "cold.chat_attributes",
  "cold.chat_suggestions",
  "cold.chat_modules",
  "cold.chat_script_state",
  "cold.chat_bookmarks",
  "cold.chat_memory",
  "cold.chat_lore_entries",
  "cold.messages",
  "cold.message_attributes",
  "cold.message_generation",
  "cold.message_prompt_info",
  "cold.message_prompt_toggles",
  "cold.message_prompt_items",
  "cold.legacy_imports",
  "system.global_author_notes",
  "system.global_author_note_settings",
  "system.restore_queue",
  "system.restore_records"
] as const;

/** Union of all qualified table names in the shared relational schema. */
export type QualifiedTableName = (typeof QUALIFIED_TABLES)[number];

/**
 * Maps a qualified `schema.table` name to its single-database SQLite name (`schema__table`).
 * 정규화된 `schema.table` 이름을 단일 데이터베이스 SQLite 이름(`schema__table`)으로 변환한다.
 *
 * @param qualified - Qualified PostgreSQL table name. 정규화된 PostgreSQL 테이블 이름.
 * @returns SQLite table name. SQLite 테이블 이름.
 */
export function toSqliteTableName(qualified: string): string {
  return qualified.replace(/\./g, "__");
}

/**
 * Maps a SQLite `schema__table` name back to its qualified `schema.table` name.
 * SQLite `schema__table` 이름을 정규화된 `schema.table` 이름으로 되돌린다.
 *
 * @param sqliteName - SQLite physical table name. SQLite 물리 테이블 이름.
 * @returns Qualified table name. 정규화된 테이블 이름.
 */
export function fromSqliteTableName(sqliteName: string): string {
  const separator = sqliteName.indexOf("__");
  if (separator <= 0) return sqliteName;
  return `${sqliteName.slice(0, separator)}.${sqliteName.slice(separator + 2)}`;
}

/**
 * Ordered column list for every qualified table (matches `drivers/postgres/schema.sql`).
 * 모든 정규화된 테이블의 정렬된 컬럼 목록(`drivers/postgres/schema.sql`과 일치).
 */
export const TABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  ...CORE_TABLE_COLUMNS,
  ...COLD_TABLE_COLUMNS,
  ...SYSTEM_EXTENSION_TABLE_COLUMNS,
};

/**
 * Columns requiring value coercion (`boolean`, `json`, or `binary`) on SQLite, keyed by qualified table name.
 * SQLite에서 값 변환(`boolean`, `json`, or `binary`)이 필요한 컬럼 맵(정규화된 테이블 이름 기준).
 */
export const COLUMN_KINDS_BY_TABLE: Readonly<
  Record<string, Readonly<Record<string, RelationalColumnKind>>>
> = {
  "system.storage_meta": {
    "singleton": "boolean",
    "initialized": "boolean"
  },
  "system.asset_catalog_state": {
    "singleton": "boolean",
    "initialized": "boolean"
  },
  "system.revisions": {
    "database_initialized": "boolean"
  },
  "system.audit_log": {
    "before_row": "json",
    "after_row": "json"
  },
  "system.settings": {
    "bool_val": "boolean"
  },
  "system.setting_values": {
    "boolean_value": "boolean"
  },
  "system.module_values": {
    "boolean_value": "boolean"
  },
  "system.plugin_records": {
    "enabled": "boolean"
  },
  "system.plugin_values": {
    "boolean_value": "boolean"
  },
  "system.plugin_custom_storage": {
    "value": "json"
  },
  "system.bot_presets": {
    "data": "json"
  },
  "system.personas": {
    "large_portrait": "boolean"
  },
  "system.modules": {
    "low_level_access": "boolean",
    "hide_icon": "boolean"
  },
  "system.plugins": {
    "enabled": "boolean"
  },
  "system.global_lore_entries": {
    "always_active": "boolean",
    "selective": "boolean",
    "case_sensitive": "boolean",
    "use_regex": "boolean"
  },
  "system.hotkeys": {
    "control": "boolean",
    "shift": "boolean",
    "alt": "boolean"
  },
  "system.loadouts": {
    "favorite": "boolean",
    "icons_present": "boolean"
  },
  "character.characters": {
    "utility_bot": "boolean",
    "is_private": "boolean"
  },
  "character.attributes": {
    "value": "json"
  },
  "character.group_members": {
    "active": "boolean"
  },
  "character.chat_folders": {
    "folded": "boolean"
  },
  "character.scripts": {
    "able_flag": "boolean",
    "trigger_payload": "json"
  },
  "character.lore_entries": {
    "always_active": "boolean",
    "selective": "boolean",
    "case_sensitive": "boolean",
    "use_regex": "boolean",
    "cache_payload": "json"
  },
  "chat.chats": {
    "is_streaming": "boolean"
  },
  "chat.attributes": {
    "value": "json"
  },
  "chat.script_state": {
    "boolean_value": "boolean"
  },
  "chat.memory": {
    "payload": "json"
  },
  "chat.lore_entries": {
    "always_active": "boolean",
    "selective": "boolean",
    "case_sensitive": "boolean",
    "use_regex": "boolean",
    "cache_payload": "json"
  },
  "chat.messages": {
    "content_binary": "binary",
    "other_user": "boolean",
    "is_comment": "boolean"
  },
  "chat.message_attributes": {
    "value": "json"
  },
  "chat.message_prompt_items": {
    "payload": "json"
  },
  "cold.archives": {
    "character_utility_bot": "boolean",
    "character_is_private": "boolean"
  },
  "cold.archive_attributes": {
    "value": "json"
  },
  "cold.group_members": {
    "active": "boolean"
  },
  "cold.chat_folders": {
    "folded": "boolean"
  },
  "cold.character_scripts": {
    "able_flag": "boolean",
    "trigger_payload": "json"
  },
  "cold.character_lore_entries": {
    "always_active": "boolean",
    "selective": "boolean",
    "case_sensitive": "boolean",
    "use_regex": "boolean",
    "cache_payload": "json"
  },
  "cold.chats": {
    "is_streaming": "boolean"
  },
  "cold.chat_attributes": {
    "value": "json"
  },
  "cold.chat_script_state": {
    "boolean_value": "boolean"
  },
  "cold.chat_memory": {
    "payload": "json"
  },
  "cold.chat_lore_entries": {
    "always_active": "boolean",
    "selective": "boolean",
    "case_sensitive": "boolean",
    "use_regex": "boolean",
    "cache_payload": "json"
  },
  "cold.messages": {
    "content_binary": "binary",
    "other_user": "boolean",
    "is_comment": "boolean"
  },
  "cold.message_attributes": {
    "value": "json"
  },
  "cold.message_prompt_items": {
    "payload": "json"
  },
  "system.global_author_note_settings": {
    "allow_script_write": "boolean"
  },
  "system.restore_queue": {
    "singleton": "boolean"
  },
  "system.restore_records": {
    "payload": "json"
  }
};

/**
 * Column kinds that have the exact same coercion kind across every table in the schema.
 * 스키마의 모든 테이블에서 동일한 변환 종류를 가지는 컬럼 맵.
 */
export const UNAMBIGUOUS_COLUMN_KINDS: Readonly<
  Record<string, RelationalColumnKind>
> = {
  "initialized": "boolean",
  "database_initialized": "boolean",
  "before_row": "json",
  "after_row": "json",
  "bool_val": "boolean",
  "boolean_value": "boolean",
  "enabled": "boolean",
  "data": "json",
  "large_portrait": "boolean",
  "low_level_access": "boolean",
  "hide_icon": "boolean",
  "always_active": "boolean",
  "selective": "boolean",
  "case_sensitive": "boolean",
  "use_regex": "boolean",
  "control": "boolean",
  "shift": "boolean",
  "alt": "boolean",
  "favorite": "boolean",
  "icons_present": "boolean",
  "utility_bot": "boolean",
  "is_private": "boolean",
  "active": "boolean",
  "folded": "boolean",
  "able_flag": "boolean",
  "trigger_payload": "json",
  "cache_payload": "json",
  "is_streaming": "boolean",
  "payload": "json",
  "content_binary": "binary",
  "other_user": "boolean",
  "is_comment": "boolean",
  "character_utility_bot": "boolean",
  "character_is_private": "boolean",
  "allow_script_write": "boolean"
};

/**
 * Computes a safe multi-row INSERT batch size honoring SQLite's 999 bind-variable limit.
 * SQLite의 999 바인드 변수 제한을 지키는 안전한 다중 행 INSERT 배치 크기를 계산한다.
 *
 * @param dialectKind - Active SQL engine kind. 활성 SQL 엔진 종류.
 * @param columnCount - Number of bound columns per inserted row. 삽입 행당 바인드 컬럼 수.
 * @param pgDefault - Default batch size used on PostgreSQL. PostgreSQL에서 사용할 기본 배치 크기.
 * @returns Bounded row count per INSERT statement. INSERT 문장당 제한된 행 수.
 */
export function safeInsertBatchRows(
  dialectKind: "postgres" | "sqlite",
  columnCount: number,
  pgDefault = 500,
): number {
  const safeColumns = Math.max(1, columnCount);
  if (dialectKind === "sqlite") {
    return Math.max(1, Math.min(200, Math.floor(900 / safeColumns)));
  }
  return Math.max(1, Math.min(pgDefault, Math.floor(60_000 / safeColumns)));
}

/**
 * Splits an identifier array into dialect-safe chunks for `IN (...)` predicates.
 * `IN (...)` 조건절에 안전하게 사용할 수 있도록 식별자 배열을 방언별 청크로 분할한다.
 *
 * @param items - Input array. 입력 배열.
 * @param dialectKind - Active SQL engine kind. 활성 SQL 엔진 종류.
 * @returns Array of non-empty chunks. 비어 있지 않은 청크 배열.
 */
export function chunkIds<T>(
  items: readonly T[],
  dialectKind: "postgres" | "sqlite",
): readonly (readonly T[])[] {
  if (items.length === 0) return [];
  const size = dialectKind === "sqlite" ? 500 : 5000;
  const chunks: (readonly T[])[] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}
