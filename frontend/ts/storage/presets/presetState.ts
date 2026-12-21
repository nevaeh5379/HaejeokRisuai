import rfdc from "rfdc";
import type { StoredBotPreset } from "@risuai/storage-core/sqlStorage";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import {
  createPresetSettings,
  PRESET_SETTING_KEYS,
  retainsMissingPresetField,
} from "@risuai/protocol/domain/presetSchema.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { normalizePromptTemplate } from "./promptTemplateNormalization";

const clone = rfdc();

export interface PresetApplyPolicy {
  doNotChangeSeperateModels: boolean;
  doNotChangeFallbackModels: boolean;
  disableSeperateParameterChangeOnPresetChange: boolean;
}
export const defaultPresetApplyPolicy: PresetApplyPolicy = {
  doNotChangeSeperateModels: false,
  doNotChangeFallbackModels: false,
  disableSeperateParameterChangeOnPresetChange: false,
};

/**
 * Rebuilds a parsed preset state with previous values for missing retained keys.
 * 누락된 유지 키에 이전 값을 적용해 파싱된 프리셋 상태를 다시 만듭니다.
 */
function applyRetainedPresetFields(
  state: PresetSettings,
  incoming: Partial<PresetSettings>,
  previous: PresetSettings,
): PresetSettings {
  const entries: [string, unknown][] = [];
  for (const key of Object.keys(state)) {
    entries.push([key, objectProperty(state, key)]);
  }
  for (const key of PRESET_SETTING_KEYS) {
    const incomingValue = objectProperty(incoming, key);
    if (incomingValue != null || !retainsMissingPresetField(key)) continue;
    const previousValue = objectProperty(previous, key);
    const index = entries.findIndex(([entryKey]) => entryKey === key);
    if (index >= 0) entries[index] = [key, previousValue];
    else entries.push([key, previousValue]);
  }
  return createPresetSettings(Object.fromEntries(entries));
}

/**
 * Normalizes one document using its own values and schema defaults.
 * 자체 값과 스키마 기본값을 사용해 문서 하나를 정규화합니다.
 */
export function createPresetSettingsState(
  preset: Partial<PresetSettings>,
): PresetSettings {
  const input = { ...preset };
  input.openrouterSubRequestModel ??= input.openrouterRequestModel;
  input.customProxySubRequestModel ??= input.customProxyRequestModel;
  // Compatibility with old portable presets, independent of the active state.
  const legacyProvider: unknown = input.openrouterProvider;
  if (typeof legacyProvider === "string") {
    input.openrouterProvider = {
      order: legacyProvider ? [legacyProvider] : [],
      only: [],
      ignore: [],
    };
  }

  const state = createPresetSettings(input);
  state.promptTemplate = normalizePromptTemplate(state.promptTemplate);
  return state;
}

/** Values stored globally when excluded from the active preset document. */
export function getSeparateModelSettings(state: Partial<PresetSettings>) {
  return {
    seperateModelsForAxModels: state.seperateModelsForAxModels,
    seperateModels: state.seperateModels,
    providerModelOverrides: state.providerModelOverrides,
  };
}

/** Applies a different preset to a running state, including legacy keep rules. */
export function applyPresetSettings(
  preset: Partial<PresetSettings>,
  previous: PresetSettings,
  policy: PresetApplyPolicy,
): PresetSettings {
  const incoming = { ...preset };
  incoming.openrouterSubRequestModel ??= preset.openrouterRequestModel;
  const state = applyRetainedPresetFields(
    createPresetSettingsState(incoming),
    incoming,
    previous,
  );

  if (policy.doNotChangeSeperateModels) {
    const separate = clone(getSeparateModelSettings(previous));
    state.seperateModelsForAxModels = separate.seperateModelsForAxModels;
    state.seperateModels = separate.seperateModels;
    state.providerModelOverrides = separate.providerModelOverrides;
  }

  if (policy.doNotChangeFallbackModels) {
    state.fallbackModels = clone(previous.fallbackModels);
    state.fallbackWhenBlankResponse = previous.fallbackWhenBlankResponse;
  }
  if (policy.disableSeperateParameterChangeOnPresetChange) {
    state.seperateParameters = clone(previous.seperateParameters);
  }

  return state;
}

export function createActivePresetSnapshot(
  state: PresetSettings,
  metadata: Pick<StoredBotPreset, "id" | "name" | "image">,
  policy: Pick<
    PresetApplyPolicy,
    "doNotChangeSeperateModels"
  > = defaultPresetApplyPolicy,
): StoredBotPreset {
  const snapshot: StoredBotPreset = { ...clone(state), ...metadata };
  if (policy.doNotChangeSeperateModels) {
    snapshot.seperateModelsForAxModels = false;
    snapshot.seperateModels = undefined;
    snapshot.providerModelOverrides = undefined;
  }
  return snapshot;
}
