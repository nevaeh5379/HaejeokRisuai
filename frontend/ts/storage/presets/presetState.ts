import rfdc from "rfdc";
import type { StoredBotPreset } from "@risuai/storage-core/sqlStorage";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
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
 * Normalizes one document using its own values and schema defaults.
 * 자체 값과 스키마 기본값을 사용해 문서 하나를 정규화함.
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

/**
 * Builds a storable preset snapshot from active preset state and metadata.
 * 활성 프리셋 상태와 메타데이터로부터 저장 가능한 프리셋 스냅샷을 생성함.
 */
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
