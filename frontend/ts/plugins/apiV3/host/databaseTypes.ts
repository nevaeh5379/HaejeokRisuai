import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { PluginStorageRecord } from "@risuai/protocol/domain/pluginTypes.ts";

export const allowedDbKeys = [
  "characters",
  "modules",
  "enabledModules",
  "moduleIntergration",
  "pluginV2",
  "personas",
  "plugins",
  "pluginCustomStorage",
  "temperature",
  "askRemoval",
  "maxContext",
  "maxResponse",
  "frequencyPenalty",
  "PresensePenalty",
  "theme",
  "textTheme",
  "lineHeight",
  "seperateModelsForAxModels",
  "seperateModels",
  "customCSS",
  "guiHTML",
  "colorSchemeName",
  "selectedPersona",
  "characterOrder",
] as const satisfies readonly (keyof Database)[];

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
 *
 * 런타임 키를 {@link PluginDatabaseKey}로 파싱하고, 허용된 데이터베이스 키가
 * 아닐 경우 `null`을 반환합니다.
 *
 * @param key - Runtime key to parse. 파싱할 런타임 키입니다.
 * @returns The matching plugin database key, or `null`. 일치하는 플러그인
 * 데이터베이스 키이거나, 없으면 `null`입니다.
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
