import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { normalizePromptTemplate } from "./promptTemplateNormalization";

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
