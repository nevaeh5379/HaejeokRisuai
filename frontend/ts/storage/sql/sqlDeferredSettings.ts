import protocolSettings from "../../../../shared/protocol/settings.ts";
import { PRESET_SETTING_KEYS } from "@risuai/protocol/domain/presetSchema.ts";

export const PROMPT_SETTING_KEYS = protocolSettings.PROMPT_SETTING_KEYS;
export const LEGACY_PERSONA_MIRROR_KEYS =
  protocolSettings.LEGACY_PERSONA_MIRROR_KEYS;
const LEGACY_PERSONA_MIRROR_KEY_SET = new Set<string>(
  LEGACY_PERSONA_MIRROR_KEYS,
);
export function isLegacyPersonaMirrorKey(key: string): boolean {
  return LEGACY_PERSONA_MIRROR_KEY_SET.has(key);
}
export const DOMAIN_STORE_SETTING_KEYS =
  protocolSettings.DOMAIN_STORE_SETTING_KEYS;
export const PRESET_STORE_SETTING_KEYS = PRESET_SETTING_KEYS;

/** Root setting keys that invalidate the persona domain. 페르소나 도메인을 무효화하는 루트 설정 키. */
export const PERSONA_ROOT_KEYS: ReadonlySet<string> = new Set([
  "activePersonaId",
  "personas",
  "selectedPersona",
  "username",
  "userIcon",
  "userNote",
  "personaPrompt",
]);

/** Root setting keys that invalidate the module domain. 모듈 도메인을 무효화하는 루트 설정 키. */
export const MODULE_ROOT_KEYS: ReadonlySet<string> = new Set([
  "modules",
  "enabledModules",
  "moduleFolders",
  "moduleOrder",
  "moduleSandboxGroups",
]);

/** Root setting keys that invalidate the preset domain. 프리셋 도메인을 무효화하는 루트 설정 키. */
export const PRESET_ROOT_KEYS: ReadonlySet<string> = new Set<string>([
  ...PRESET_STORE_SETTING_KEYS,
  "activeBotPresetId",
]);

/** Root setting keys that invalidate the plugin domain. 플러그인 도메인을 무효화하는 루트 설정 키. */
export const PLUGIN_ROOT_KEYS: ReadonlySet<string> = new Set(["plugins"]);

const PRESET_STORE_SETTING_KEY_SET = new Set<string>(PRESET_STORE_SETTING_KEYS);
const PROMPT_SETTING_KEY_SET = new Set<string>(PROMPT_SETTING_KEYS);
export function isPresetStoreSettingKey(key: string): boolean {
  return PRESET_STORE_SETTING_KEY_SET.has(key);
}
export const NON_SETTINGS_ROOT_KEYS = protocolSettings.NON_SETTINGS_ROOT_KEYS;
export const SETTINGS_STORE_EXCLUDED_KEYS = [
  ...NON_SETTINGS_ROOT_KEYS,
  ...DOMAIN_STORE_SETTING_KEYS,
];

export const DEFERRED_STARTUP_SETTING_KEYS =
  protocolSettings.DEFERRED_STARTUP_SETTING_KEYS;

export type SqlDeferredDomain = "loreBook" | "scripts" | "prompts";

export function getSqlDeferredDomain(key: string): SqlDeferredDomain | null {
  if (key === "loreBook") return "loreBook";
  if (key === "globalscript") return "scripts";
  if (PROMPT_SETTING_KEY_SET.has(key)) return "prompts";
  return null;
}
