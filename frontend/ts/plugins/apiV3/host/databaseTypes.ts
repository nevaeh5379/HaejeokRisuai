import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { PluginStorageRecord } from "@risuai/protocol/domain/pluginTypes.ts";

export const COLLECTION_DATABASE_KEYS = [
  "characters",
  "modules",
  "plugins",
] as const satisfies readonly (keyof Database)[];

export const PRESET_DATABASE_KEYS = [
  "moduleIntergration",
  "temperature",
  "maxContext",
  "maxResponse",
  "frequencyPenalty",
  "PresensePenalty",
  "seperateModelsForAxModels",
  "seperateModels",
] as const satisfies readonly (keyof PresetFields & keyof Database)[];

export const SETTING_DATABASE_KEYS = [
  "pluginV2",
  "askRemoval",
  "theme",
  "textTheme",
  "lineHeight",
  "customCSS",
  "guiHTML",
  "colorSchemeName",
  "characterOrder",
] as const satisfies readonly (keyof SettingFields & keyof Database)[];

export const SPECIAL_DATABASE_KEYS = [
  "personas",
  "selectedPersona",
  "pluginCustomStorage",
] as const satisfies readonly (keyof Database)[];

export const allowedDbKeys = [
  ...COLLECTION_DATABASE_KEYS,
  "enabledModules",
  ...PRESET_DATABASE_KEYS,
  ...SETTING_DATABASE_KEYS,
  ...SPECIAL_DATABASE_KEYS,
] as const satisfies readonly (keyof Database)[];

export type PresetDatabaseKey = (typeof PRESET_DATABASE_KEYS)[number];
export type SettingDatabaseKey = (typeof SETTING_DATABASE_KEYS)[number];
export type SpecialDatabaseKey = (typeof SPECIAL_DATABASE_KEYS)[number];

export type PluginDatabaseKey = (typeof allowedDbKeys)[number];
export type PluginDatabaseFields = Omit<
  Pick<Database, PluginDatabaseKey>,
  "pluginCustomStorage"
> & {
  pluginCustomStorage: PluginStorageRecord;
};
export type PluginDatabase = Partial<PluginDatabaseFields> &
  PluginStorageRecord;

/**
 * Parses a runtime key into a {@link PluginDatabaseKey}, or returns `null`
 * when the key is not one of the allowed database keys.
 * 런타임 키를 {@link PluginDatabaseKey}로 파싱하며, 허용된 데이터베이스 키가
 * 아니면 `null`을 반환함.
 *
 * @param key - Runtime key to parse. 파싱할 런타임 키.
 * @returns Matching plugin database key, or `null`. 일치하는 플러그인 데이터베이스 키, 없으면 `null`.
 */
export function isPluginDatabaseKey(key: string): PluginDatabaseKey | null {
  for (const allowed of allowedDbKeys) {
    if (allowed === key) return allowed;
  }
  return null;
}

export type PluginDatabaseLite = Omit<
  Partial<PluginDatabaseFields>,
  "plugins"
> &
  PluginStorageRecord & { plugins?: never };
