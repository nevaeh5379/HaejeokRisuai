import type { SettingItem, SettingContext, SettingKey } from "./types";
import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import {
  buildNestedBindPathObject,
  readSettingPathControlValue,
  readSettingRootControlValue,
  type SettingControlValue,
} from "../boundaries/settings";
import {
  isPresetStoreSettingKey,
  PRESET_STORE_SETTING_KEYS,
} from "../storage/sql/sqlDeferredSettings";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { getMessageByKey } from "src/lang/dynamic";
import { accessibilitySettingsItems } from "./accessibilitySettingsData";
import { advancedSettingsItems } from "./advancedSettingsData";
import {
  basicParameterItems,
  modelSpecificParameterItems,
  penaltyParameterItems,
  samplingParameterItems,
  seedSetting,
} from "./botSettingsParamsData";
import { chatFormatSettingsItems } from "./chatFormatSettingsData";
import { displaySettingsItems } from "./displaySettingsData.svelte";

/**
 * Sentinel value representing an uninitialized local state in wrapper components.
 * Used instead of `undefined` so that a legitimate `undefined` DB value
 * can still be written back without being silently ignored.
 */
export const UNINITIALIZED = Symbol("uninitialized");

/** Root setting value domain used by the data-driven UI. */
type RootSettingValue = SettingFields[SettingKey];

const OBJECT_SETTING_KEYS = [
  "formatingOrder",
  "googleSafetySettings",
  "bias",
  "ooba",
  "ainconfig",
  "NAISettings",
  "promptTemplate",
  "localStopStrings",
  "reverseProxyOobaArgs",
  "promptSettings",
  "openrouterProvider",
  "customFlags",
  "regex",
  "seperateModels",
  "providerModelOverrides",
  "fallbackModels",
  "seperateParameters",
  "modelTools",
  "dynamicOutput",
  "illustration",
  "loreBook",
  "sdConfig",
  "NAIImgConfig",
  "customTextTheme",
  "characterOrder",
  "moduleOrder",
  "hordeConfig",
  "novelai",
  "globalscript",
  "account",
  "colorScheme",
  "customColorScheme",
  "deeplOptions",
  "deeplXOptions",
  "translatorPresets",
  "google",
  "additionalParams",
  "globalChatVariables",
  "comfyConfig",
  "statics",
  "customQuotesData",
  "pluginV2",
  "banCharacterset",
  "hypaV3Settings",
  "hypaV3Presets",
  "blockedRealmCreators",
  "upstreamSaveKV",
  "OaiCompAPIKeys",
  "hypaCustomSettings",
  "hotkeys",
  "customModels",
  "authRefreshes",
  "pluginCustomStorage",
  "openaiCompatImage",
  "wavespeedImage",
  "promptDiffPrefs",
  "characterFavorites",
  "characterHidden",
  "loadouts",
  "loadoutApplyOptions",
  "customSidebarItems",
  "personas",
  "modules",
  "enabledModules",
  "moduleFolders",
  "moduleSandboxGroups",
] as const satisfies readonly SettingKey[];

/**
 * Finds a runtime setting key among the known object-valued keys.
 * 알려진 객체 값 키 중에서 런타임 설정 키를 찾음.
 *
 * @param candidate - Runtime key text to resolve. 확인할 런타임 키 문자열.
 * @returns The matching setting key, or undefined. 일치하는 설정 키 또는 undefined.
 */
function findObjectSettingKey(candidate: string): SettingKey | undefined {
  return OBJECT_SETTING_KEYS.find((key) => key === candidate);
}


/**
 * Reads a root setting value from a typed `SettingContext`.
 * 타입된 `SettingContext`에서 루트 설정 값을 읽음.
 */
function readRootObjectValue(
  key: SettingKey,
  ctx: SettingContext,
): SettingFields[SettingKey] | undefined {
  const presetKey = PRESET_STORE_SETTING_KEYS.find((k) => k === key);
  if (presetKey !== undefined) return ctx.preset[presetKey];
  return ctx.db[key];
}

/**
 * Persists a setting value directly through SQL storage.
 * SQL 저장소를 통해 설정 값을 직접 저장함.
 *
 * @param key - Root setting key to write. 저장할 루트 설정 키.
 * @param value - Value to persist. 저장할 값.
 * @param presetId - Preset shown during editing. 편집 시 표시된 프리셋 ID.
 */
async function setSetting<K extends SettingKey>(
  key: K,
  value: SettingFields[K],
  presetId: string,
): Promise<void> {
  if (isPresetStoreSettingKey(key)) {
    const sql = await getSqlStorage();
    if (presetId) {
      const patch: PresetUpdate = { [key]: value };
      await sql.preset.update(presetId, patch);
    }
    return;
  }
  const sql = await getSqlStorage();
  await sql.setting.set(key, value);
}

export function getLabel(item: SettingItem): string {
  if (item.labelKey) {
    const localized = getMessageByKey(item.labelKey);
    if (localized.length > 0) return localized;
  }

  return item.fallbackLabel ?? "";
}

export function getSettingValue(
  item: SettingItem,
  ctx: SettingContext,
): SettingControlValue {
  if (item.getValue) return item.getValue(ctx);
  if (item.bindPath) {
    return readSettingPathControlValue(
      ctx.db,
      ctx.preset,
      item.bindPath,
      PRESET_STORE_SETTING_KEYS,
    );
  }
  if (item.bindKey) {
    return readSettingRootControlValue(
      ctx.db,
      ctx.preset,
      item.bindKey,
      PRESET_STORE_SETTING_KEYS,
    );
  }
  return undefined;
}

/**
 * Writes one value through a nested bindPath, creating missing intermediate
 * objects, and persists the mutated root object.
 * 중첩 객체를 거쳐 하나 이상의 값을 기록하며, 없는 중간 객체를 생성한 후 변경된
 * 루트 객체를 저장함.
 */
async function writeBindPathValue(
  bindPath: string,
  newValue: RootSettingValue,
  ctx: SettingContext,
): Promise<void> {
  const parts = bindPath.split(".");
  const root = parts.shift();
  const leaf = parts.pop();
  if (root === undefined || leaf === undefined) return;
  const rootKey = findObjectSettingKey(root);
  if (rootKey === undefined) return;
  const state = buildNestedBindPathObject(
    readRootObjectValue(rootKey, ctx),
    parts,
    leaf,
    newValue ?? null,
  );
  await setSetting(rootKey, state, ctx.preset.id);
}

const customWrites = new Map<SettingKey, Promise<void>>();

async function saveCustomSetting(
  key: SettingKey,
  apply: NonNullable<SettingItem["setValue"]>,
  value: RootSettingValue,
  ctx: SettingContext,
) {
  const run = async () => {
    const sql = await getSqlStorage();
    const stored = await sql.setting.get(key);
    const draft: SettingContext = { ...ctx, db: { ...ctx.db, [key]: stored } };
    apply(draft, value);
    const current = draft.db[key];
    if (current !== undefined) await setSetting(key, current, ctx.preset.id);
  };
  const previous = customWrites.get(key) ?? Promise.resolve();
  const write = previous.then(run, run);
  customWrites.set(key, write);
  try {
    await write;
  } finally {
    if (customWrites.get(key) === write) customWrites.delete(key);
  }
}

/**
 * Persists a setting change to SQL storage and runs the item's `onChange`
 * callback only after persistence completes so side-effect readers never
 * observe stale cached values.
 * 설정 변경을 SQL 저장소에 저장하고, 부수 효과 읽기가 오래된 캐시 값을
 * 읽지 않도록 저장이 완료된 뒤에만 항목의 `onChange` 콜백을 실행함.
 *
 * @param item - Setting item metadata. 설정 항목 메타데이터.
 * @param newValue - New value to persist. 저장할 새 값.
 * @param ctx - Active setting context. 활성 설정 컨텍스트.
 * @returns Promise resolving after persistence and `onChange` invocation. 저장 및 `onChange` 호출 후 완료되는 Promise.
 */
export async function setSettingValue(
  item: SettingItem,
  newValue: RootSettingValue,
  ctx: SettingContext,
): Promise<void> {
  if (item.setValue && item.bindKey) {
    await saveCustomSetting(item.bindKey, item.setValue, newValue, ctx);
  } else if (item.setValue) {
    item.setValue(ctx, newValue);
  } else if (item.bindPath) {
    await writeBindPathValue(item.bindPath, newValue, ctx);
  } else if (item.bindKey) {
    await setSetting(item.bindKey, newValue, ctx.preset.id);
  }

  if (item.onChange) item.onChange(newValue, ctx);
}

/**
 * Check if item should be visible based on condition
 */
export function checkCondition(
  item: SettingItem,
  ctx: SettingContext,
): boolean {
  if (!item.condition) return true;
  return item.condition(ctx);
}

export function getFullSettingsData(searchTerm = "") {
  const full = accessibilitySettingsItems.concat(
    advancedSettingsItems,
    basicParameterItems,
    seedSetting,
    samplingParameterItems,
    penaltyParameterItems,
    modelSpecificParameterItems,
    chatFormatSettingsItems,
    displaySettingsItems,
  );

  if (!searchTerm) return full;

  const lowerSearch = searchTerm.toLowerCase();
  return full.filter((item) => {
    const label = getLabel(item).toLowerCase();
    const keywords = item.keywords?.map((k) => k.toLowerCase()) || [];
    return (
      label.includes(lowerSearch) ||
      keywords.some((k) => k.includes(lowerSearch))
    );
  });
}
