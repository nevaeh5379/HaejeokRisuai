/**
 * Static table declarations for the settings relation projection, split out of
 * `settingRelations.ts` to keep both files within the line budget.
 */

import type { Selectable } from "kysely";
import type { SystemTables } from "../../shared/protocol/tables/system.ts";

/** Table names of the projected setting relation definitions. */
export type SettingRelationTableName =
  | "system.personas"
  | "system.modules"
  | "system.plugins"
  | "system.global_lorebooks"
  | "system.global_lore_entries"
  | "system.global_lore_cache_items"
  | "system.translator_presets"
  | "system.hotkeys"
  | "system.custom_models"
  | "system.custom_model_flags"
  | "system.loadouts"
  | "system.loadout_character_refs"
  | "system.loadout_module_refs"
  | "system.loadout_variables"
  | "system.loadout_icons"
  | "system.custom_sidebar_items"
  | "system.ordered_text_settings"
  | "system.ordered_number_settings"
  | "system.string_map_settings"
  | "system.bias_entries"
  | "system.additional_parameters"
  | "system.fallback_models"
  | "system.openrouter_provider_rules";

/** One projected relation row; `setting_key` stays a runtime string. */
type SettingRelationRowOf<TName extends SettingRelationTableName> = Omit<
  Selectable<SystemTables[TName]>,
  "setting_key"
> & { setting_key: string };

/** One projected setting relation table declared by the settings codec. */
export type RelationDefinition<T extends SettingRelationTableName = SettingRelationTableName> = {
  [Name in T]: {
  table: Name;
  columns: (keyof RelationRows[Name][number] & string)[];
  types: string[];
  settingKeys: string[];
  };
}[T];

/** Base table declarations; `settingKeys` is attached from the key map. */
type BaseRelationDefinition = {
  [Name in SettingRelationTableName]: Omit<RelationDefinition<Name>, "settingKeys">;
}[SettingRelationTableName];

/** Per-table projected rows, keyed by table name. */
export type RelationRows = {
  [TName in SettingRelationTableName]: SettingRelationRowOf<TName>[];
};

export const ORDERED_TEXT_KEYS = new Set([
  "formatingOrder",
  "localStopStrings",
  "enabledModules",
  "banCharacterset",
  "modelTools",
]);
export const STRING_MAP_KEYS = new Set([
  "globalChatVariables",
  "OaiCompAPIKeys",
  "seperateModels",
]);

const BASE_DEFINITIONS: BaseRelationDefinition[] = [
  {
    table: "system.personas",
    columns: [
      "setting_key",
      "position",
      "persona_id",
      "name",
      "prompt",
      "icon",
      "large_portrait",
      "note",
      "embedded_module_id",
    ],
    types: [
      "text",
      "integer",
      "text",
      "text",
      "text",
      "text",
      "boolean",
      "text",
      "text",
    ],
  },
  {
    table: "system.modules",
    columns: [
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
      "icon",
    ],
    types: [
      "text",
      "integer",
      "text",
      "text",
      "text",
      "text",
      "boolean",
      "boolean",
      "text",
      "text",
      "text",
      "text",
      "text",
    ],
  },
  {
    table: "system.plugins",
    columns: [
      "setting_key",
      "position",
      "name",
      "display_name",
      "script",
      "api_version",
      "plugin_version",
      "update_url",
      "enabled",
    ],
    types: [
      "text",
      "integer",
      "text",
      "text",
      "text",
      "text",
      "text",
      "text",
      "boolean",
    ],
  },
  {
    table: "system.global_lorebooks",
    columns: ["setting_key", "position", "name"],
    types: ["text", "integer", "text"],
  },
  {
    table: "system.global_lore_entries",
    columns: [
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
      "cache_key",
    ],
    types: [
      "text",
      "integer",
      "integer",
      "text",
      "text",
      "text",
      "integer",
      "text",
      "text",
      "text",
      "boolean",
      "boolean",
      "boolean",
      "double precision",
      "boolean",
      "integer",
      "text",
      "text",
    ],
  },
  {
    table: "system.global_lore_cache_items",
    columns: [
      "setting_key",
      "book_position",
      "lore_position",
      "position",
      "value",
    ],
    types: ["text", "integer", "integer", "integer", "text"],
  },
  {
    table: "system.translator_presets",
    columns: ["setting_key", "position", "name", "prompt", "max_response"],
    types: ["text", "integer", "text", "text", "integer"],
  },
  {
    table: "system.hotkeys",
    columns: [
      "setting_key",
      "position",
      "key",
      "control",
      "shift",
      "alt",
      "action",
    ],
    types: ["text", "integer", "text", "boolean", "boolean", "boolean", "text"],
  },
  {
    table: "system.custom_models",
    columns: [
      "setting_key",
      "position",
      "id",
      "internal_id",
      "url",
      "format",
      "tokenizer",
      "api_key",
      "name",
      "params",
    ],
    types: [
      "text",
      "integer",
      "text",
      "text",
      "text",
      "integer",
      "integer",
      "text",
      "text",
      "text",
    ],
  },
  {
    table: "system.custom_model_flags",
    columns: ["setting_key", "model_position", "position", "flag"],
    types: ["text", "integer", "integer", "integer"],
  },
  {
    table: "system.loadouts",
    columns: [
      "setting_key",
      "position",
      "id",
      "name",
      "last_used",
      "favorite",
      "preset_name",
      "persona_id",
      "icons_present",
    ],
    types: [
      "text",
      "integer",
      "text",
      "text",
      "bigint",
      "boolean",
      "text",
      "text",
      "boolean",
    ],
  },
  {
    table: "system.loadout_character_refs",
    columns: ["setting_key", "loadout_position", "position", "character_id"],
    types: ["text", "integer", "integer", "text"],
  },
  {
    table: "system.loadout_module_refs",
    columns: ["setting_key", "loadout_position", "position", "module_id"],
    types: ["text", "integer", "integer", "text"],
  },
  {
    table: "system.loadout_variables",
    columns: ["setting_key", "loadout_position", "key", "value"],
    types: ["text", "integer", "text", "text"],
  },
  {
    table: "system.loadout_icons",
    columns: ["setting_key", "loadout_position", "position", "asset_id"],
    types: ["text", "integer", "integer", "text"],
  },
  {
    table: "system.custom_sidebar_items",
    columns: ["setting_key", "position", "id", "item_type", "subtype", "label"],
    types: ["text", "integer", "text", "text", "text", "text"],
  },
  {
    table: "system.ordered_text_settings",
    columns: ["setting_key", "position", "value"],
    types: ["text", "integer", "text"],
  },
  {
    table: "system.ordered_number_settings",
    columns: ["setting_key", "position", "value"],
    types: ["text", "integer", "double precision"],
  },
  {
    table: "system.string_map_settings",
    columns: ["setting_key", "key", "value"],
    types: ["text", "text", "text"],
  },
  {
    table: "system.bias_entries",
    columns: ["setting_key", "position", "phrase", "bias"],
    types: ["text", "integer", "text", "double precision"],
  },
  {
    table: "system.additional_parameters",
    columns: ["setting_key", "position", "key", "value"],
    types: ["text", "integer", "text", "text"],
  },
  {
    table: "system.fallback_models",
    columns: ["setting_key", "category", "position", "model"],
    types: ["text", "text", "integer", "text"],
  },
  {
    table: "system.openrouter_provider_rules",
    columns: ["setting_key", "rule_type", "position", "provider"],
    types: ["text", "text", "integer", "text"],
  },
];


const TABLE_SETTING_KEYS: Record<SettingRelationTableName, string[]> = {
  "system.personas": ["personas"],
  "system.modules": ["modules"],
  "system.plugins": ["plugins", "pluginV2"],
  "system.global_lorebooks": ["loreBook"],
  "system.global_lore_entries": ["loreBook"],
  "system.global_lore_cache_items": ["loreBook"],
  "system.translator_presets": ["translatorPresets"],
  "system.hotkeys": ["hotkeys"],
  "system.custom_models": ["customModels"],
  "system.custom_model_flags": ["customModels"],
  "system.loadouts": ["loadouts"],
  "system.loadout_character_refs": ["loadouts"],
  "system.loadout_module_refs": ["loadouts"],
  "system.loadout_variables": ["loadouts"],
  "system.loadout_icons": ["loadouts"],
  "system.custom_sidebar_items": ["customSidebarItems"],
  "system.ordered_text_settings": [...ORDERED_TEXT_KEYS],
  "system.ordered_number_settings": ["customFlags"],
  "system.string_map_settings": [...STRING_MAP_KEYS],
  "system.bias_entries": ["bias"],
  "system.additional_parameters": ["additionalParams"],
  "system.fallback_models": ["fallbackModels"],
  "system.openrouter_provider_rules": ["openrouterProvider"],
};


export const SETTING_RELATION_DEFINITIONS: RelationDefinition[] = BASE_DEFINITIONS.map(
  (definition) => ({
    ...definition,
    settingKeys: TABLE_SETTING_KEYS[definition.table],
  }),
);
