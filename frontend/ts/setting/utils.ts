import { z } from "zod";
import type { SettingItem, SettingContext, SettingKey } from "./types";
import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const ARRAY_INDEX_PATTERN = /^(0|[1-9]\d*)$/;

/**
 * Reads a single dynamic property from a runtime object or array while blocking
 * prototype-polluting keys.
 * 프로토타입 오염 키를 차단하며 런타임 객체 또는 배열에서 단일 동적 속성을 읽음.
 *
 * @param target - Object or array to inspect. 검사할 객체 또는 배열.
 * @param key - Property name or array index. 속성 이름 또는 배열 인덱스.
 * @returns Property value, or `undefined` when missing or blocked. 속성 값, 없거나 차단되면 `undefined`.
 */
function readSafeProperty(target: unknown, key: string): unknown {
  if (BLOCKED_KEYS.has(key)) return undefined;
  if (typeof target !== "object" || target === null) return undefined;
  if (Array.isArray(target)) {
    if (key === "length") return target.length;
    if (!ARRAY_INDEX_PATTERN.test(key)) return undefined;
    const item: unknown = target[Number(key)];
    return item;
  }
  const parsed = z.strictObject({ [key]: z.unknown() }).safeParse(target);
  return parsed.success ? parsed.data[key] : undefined;
}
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
 * Reads a root setting value from an untrusted key string by walking the object.
 * 신뢰할 수 없는 키 문자열로 객체를 순회하며 루트 설정 값을 읽음.
 */
function readSettingValue(key: string, ctx: SettingContext): unknown {
  const presetKey = PRESET_STORE_SETTING_KEYS.find((k) => k === key);
  if (presetKey !== undefined) return ctx.preset[presetKey];
  return readSafeProperty(ctx.db, key);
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
    if (localized) return localized;
  }

  return item.fallbackLabel ?? "";
}

export function getSettingValue(item: SettingItem, ctx: SettingContext): unknown {
  if (item.getValue) return item.getValue(ctx);

  if (item.bindPath) {
    const parts = item.bindPath.split(".");
    const root = parts.shift();
    // SettingPath checks the root and nested key when the item is defined.
    let value: unknown =
      root === undefined ? undefined : readSettingValue(root, ctx);
    for (const part of parts) {
      value = readSafeProperty(value, part);
    }

    return value;
  }
  if (item.bindKey) return readSettingValue(item.bindKey, ctx);

  return undefined;
}

function parseBindPathObject(value: unknown): object | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

function readOwnProperty(target: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(target, key)?.value;
}

function setObjectField(target: object, key: string, value: unknown): object {
  const entries: Array<[string, unknown]> = Object.entries(target);
  const index = entries.findIndex(([entryKey]) => entryKey === key);
  if (index >= 0) entries[index] = [key, value];
  else entries.push([key, value]);
  return Object.fromEntries(entries);
}

function setNestedBindPathField(
  target: unknown,
  parts: readonly string[],
  leaf: string,
  value: unknown,
): object {
  const base = parseBindPathObject(target) ?? {};
  if (parts.length === 0) {
    return setObjectField(base, leaf, value);
  }
  const part = parts[0];
  const rest = parts.slice(1);
  const child = setNestedBindPathField(
    readOwnProperty(base, part),
    rest,
    leaf,
    value,
  );
  return setObjectField(base, part, child);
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
  const state = setNestedBindPathField(
    readSettingValue(root, ctx),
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
