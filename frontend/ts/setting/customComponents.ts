/**
 * Custom Component Registry
 *
 * Maps component IDs (strings) to actual Svelte components.
 * This enables the data-driven settings structure to reference
 * complex components without circular import issues.
 *
 * Usage in settings data:
 *   { type: 'custom', componentId: 'ModelSelector' }
 *
 * The SettingRenderer will look up the component from this registry
 * and render it dynamically.
 */

import type { Component } from "svelte";

// Import custom components here
import SeparateParametersSection from "src/lib/Setting/Pages/SeparateParametersSection.svelte";
import TranslatorPresetSettings from "src/lib/Setting/Pages/Language/TranslatorPresetSettings.svelte";
import BanCharacterSetSettings from "src/lib/Setting/Pages/Advanced/BanCharacterSetSettings.svelte";
import CustomModelsSettings from "src/lib/Setting/Pages/Advanced/CustomModelsSettings.svelte";
import SettingsExportButtons from "src/lib/Setting/Pages/Advanced/SettingsExportButtons.svelte";
import CustomSidebarConfigButton from "src/lib/Setting/Pages/Advanced/CustomSidebarConfigButton.svelte";
import ColorSchemeSelect from "src/lib/Setting/Pages/Display/ColorSchemeSelect.svelte";
import CustomColorSchemeEditor from "src/lib/Setting/Pages/Display/CustomColorSchemeEditor.svelte";
import CustomTextThemeEditor from "src/lib/Setting/Pages/Display/CustomTextThemeEditor.svelte";
import CustomBackgroundToggle from "src/lib/Setting/Pages/Display/CustomBackgroundToggle.svelte";
import NullableTextColorToggle from "src/lib/Setting/Pages/Display/NullableTextColorToggle.svelte";
import NotificationToggle from "src/lib/Setting/Pages/Display/NotificationToggle.svelte";

/**
 * Registry of custom components.
 * Add new components here as needed.
 */
export interface CustomComponentProps {
  field: "textScreenColor" | "textScreenBorder";
  labelKey: "textBackgrounds" | "textScreenBorder";
  defaultColor: string;
}

type RegisteredCustomComponent = Component<Partial<CustomComponentProps>>;

function registerCustomComponent(
  component: object,
): RegisteredCustomComponent {
  return component as unknown as RegisteredCustomComponent;
}

export const customComponents: Record<string, RegisteredCustomComponent> = {
  SeparateParametersSection: registerCustomComponent(SeparateParametersSection),
  TranslatorPresetSettings: registerCustomComponent(TranslatorPresetSettings),
  BanCharacterSetSettings: registerCustomComponent(BanCharacterSetSettings),
  CustomModelsSettings: registerCustomComponent(CustomModelsSettings),
  SettingsExportButtons: registerCustomComponent(SettingsExportButtons),
  CustomSidebarConfig: registerCustomComponent(CustomSidebarConfigButton),
  ColorSchemeSelect: registerCustomComponent(ColorSchemeSelect),
  CustomColorSchemeEditor: registerCustomComponent(CustomColorSchemeEditor),
  CustomTextThemeEditor: registerCustomComponent(CustomTextThemeEditor),
  CustomBackgroundToggle: registerCustomComponent(CustomBackgroundToggle),
  NullableTextColorToggle: registerCustomComponent(NullableTextColorToggle),
  NotificationToggle: registerCustomComponent(NotificationToggle),
  // Add more as we migrate complex settings
};

/**
 * Type-safe component ID type.
 * Will be populated as components are added to the registry.
 */
export type CustomComponentId = keyof typeof customComponents;

