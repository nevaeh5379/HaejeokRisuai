import type { SettingItem, SettingContext, SettingKey } from "./types";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import { isPresetStoreSettingKey } from "../storage/sql/sqlDeferredSettings";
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

/**
 * Reads a setting value from the provided settings/preset snapshot.
 * 제공된 설정/프리셋 스냅샷에서 설정 값을 읽습니다.
 *
 * @param key - Root setting or preset key to read. 읽을 루트 설정 또는 프리셋 키입니다.
 * @param ctx - Current settings context snapshot. 현재 설정 컨텍스트 스냅샷입니다.
 * @returns The current value from the owning snapshot. 소유 스냅샷의 현재 값입니다.
 */
function getSetting(key: SettingKey, ctx: SettingContext) {
  if (isPresetStoreSettingKey(key)) return ctx.preset[key];
  return ctx.db[key];
}

/**
 * Persists a setting value directly through SQL storage.
 * SQL 저장소를 통해 설정 값을 직접 저장합니다.
 *
 * @param key - Root setting or preset key to write. 저장할 루트 설정 또는 프리셋 키입니다.
 * @param value - Value to persist. 저장할 값입니다.
 */
async function setSetting(
  key: SettingKey,
  value: unknown,
): Promise<void> {
  if (isPresetStoreSettingKey(key)) {
    const sql = await getSqlStorage();
    const active = await sql.preset.active.get();
    let targetId = active?.id ?? null;
    if (!targetId) {
      const first = await sql.preset.list({ offset: 0, limit: 1 });
      targetId = first[0]?.id ?? null;
    }
    if (targetId) {
      await sql.preset.update(
        targetId,
        { [key]: value as PresetSettings[typeof key] } as PresetUpdate,
      );
    }
    return;
  }
  const sql = await getSqlStorage();
  await sql.setting.set(key, value as SettingFields[typeof key]);
}

export function getLabel(item: SettingItem): string {
  if (item.labelKey) {
    const localized = getMessageByKey(item.labelKey);
    if (localized) return localized;
  }

  return item.fallbackLabel ?? "";
}

export function getSettingValue(item: SettingItem, ctx: SettingContext): any {
  if (item.getValue) return item.getValue(ctx);

  if (item.bindPath) {
    const parts = item.bindPath.split(".");
    // SettingPath checks the root and nested key when the item is defined.
    let value: any = getSetting(parts.shift() as SettingKey, ctx);
    for (const part of parts) value = value?.[part];

    return value;
  }
  if (item.bindKey) return getSetting(item.bindKey, ctx);

  return undefined;
}

export function setSettingValue(
  item: SettingItem,
  newValue: any,
  ctx: SettingContext,
): void {
  if (item.setValue) {
    item.setValue(ctx, newValue);
    if (item.bindKey) {
      void setSetting(item.bindKey, getSetting(item.bindKey, ctx));
    }
  } else if (item.bindPath) {
    const parts = item.bindPath.split(".");
    const root = parts.shift() as SettingKey;
    const state: any = getSetting(root, ctx) ?? {};
    let obj: any = state;
    for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]] ??= {};

    obj[parts[parts.length - 1]] = newValue;
    void setSetting(root, state);
  } else if (item.bindKey) {
    void setSetting(item.bindKey, newValue);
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
