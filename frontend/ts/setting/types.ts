/**
 * Settings Structure Types
 *
 * This module defines the schema for data-driven settings UI.
 * Settings are defined as data and rendered automatically by SettingRenderer.
 */

import type { ZeroArgMessageKey } from "src/lang/dynamic";
import type { SettingControlValue } from "../boundaries/settings";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";

/** Snapshot of root settings used by the settings renderer. 설정 렌더러가 사용하는 루트 설정 스냅샷. */
export type SettingsState = SettingFields;
/** Snapshot of active preset fields used by the settings renderer. 설정 렌더러가 사용하는 활성 프리셋 필드 스냅샷. */
export type PresetState = PresetFields;

export type SettingKey = keyof SettingsState;
/** Nested bindings must name an existing property of a settings/preset object. */
export type SettingPath = {
  [K in SettingKey]: NonNullable<SettingsState[K]> extends object
    ? `${K}.${Extract<keyof NonNullable<SettingsState[K]>, string>}`
    : never;
}[SettingKey];
import type {
  CustomComponentId,
  CustomComponentProps,
} from "./customComponents";
import type { LLMModel } from "../model/types";

/**
 * Context passed to condition functions for visibility checks
 */
export interface SettingContext {
  db: Partial<SettingsState>;
  preset: PresetState;
  modelInfo: LLMModel;
  subModelInfo: LLMModel;
}

/**
 * Supported setting input types
 */
export type SettingType =
  | "check" // Checkbox (CheckInput)
  | "text" // Text input (TextInput)
  | "number" // Number input (NumberInput)
  | "textarea" // Multiline text (TextAreaInput)
  | "slider" // Slider (SliderInput)
  | "select" // Dropdown (SelectInput)
  | "segmented" // Sliding segmented control (SegmentedControl)
  | "color" // Color picker (ColorInput)
  | "header" // Section header (h2, span, warning)
  | "button" // Action button (Button)
  | "accordion" // Collapsible section (Accordion)
  | "custom"; // Custom component from registry

/**
 * Select option for dropdown
 */
export interface SelectOption {
  value: string;
  label?: string;
  /** i18n key for translation — takes precedence over label */
  labelKey?: ZeroArgMessageKey;
  /** Optional condition — when provided, the option is only shown if this returns true */
  condition?: (ctx: SettingContext) => boolean;
}

/**
 * Segment option for sliding segmented control
 */
export interface SegmentOption {
  value: string | number;
  label?: string;
  /** i18n key for translation — takes precedence over label */
  labelKey?: ZeroArgMessageKey;
  /** Optional condition — when provided, the option is only shown if this returns true */
  condition?: (ctx: SettingContext) => boolean;
}

/**
 * Type-specific options for setting items
 */
export interface SettingOptions {
  // number, slider
  min?: number;
  max?: number;
  step?: number;
  fixed?: number; // Decimal places for slider
  disableable?: boolean; // Allow -1000 to disable
  customText?: string | ((value: number) => string); // Custom display text for slider
  multiple?: number; // Multiplier for display value
  nullable?: boolean; // Allow null for color inputs

  // select
  selectOptions?: SelectOption[];

  // segmented control
  segmentOptions?: SegmentOption[];

  // text, textarea
  placeholder?: string;
  hideText?: boolean; // For password-like inputs
  inputClassName?: string;
  marginBottom?: boolean;
  popupLanguage?: string;

  // button
  onClick?: () => void | Promise<void>;

  // header
  level?: "h2" | "span" | "warning";

  // accordion
  styled?: boolean; // Use styled accordion
  children?: SettingItem[]; // Nested items inside accordion
}

/**
 * Single setting item definition
 */
export interface SettingItem {
  /** Unique identifier for this setting */
  id: string;

  /** UI component type */
  type: SettingType;

  /** Language key for label (language.xxx) */
  labelKey?: ZeroArgMessageKey;

  /** Fallback label if language key doesn't exist */
  fallbackLabel?: string;

  /** Key for help tooltip lookup in language.help */
  helpKey?: string;

  /** If true, the help icon will show as unrecommended (triangle warning icon) */
  helpUnrecommended?: boolean;

  /** If true, shows an additional experimental marker (flask icon) */
  showExperimental?: boolean;

  /**
   * Settings/preset key for binding, routed to the owning store.
   * Only for input types (check, text, number, textarea, slider, select, color)
   */
  bindKey?: SettingKey;

  /**
   * Path for nested object binding (e.g., 'ooba.top_p')
   * Use when binding to nested properties like activePreset.ooba.top_p
   * Takes precedence over bindKey if both are specified
   */
  bindPath?: SettingPath;

  /**
   * Condition function for visibility
   * Return true to show, false to hide
   * @param ctx - Contains db, modelInfo, and subModelInfo
   */
  condition?: (ctx: SettingContext) => boolean;

  /** Type-specific options */
  options?: SettingOptions;

  /** Search keywords for future search feature */
  keywords?: string[];

  /** Custom CSS classes for the main container or label */
  classes?: string;

  /** Custom CSS classes for wrapper around label + input controls */
  containerClasses?: string;

  /**
   * Component ID for custom components (type: 'custom')
   * Must be a key in customComponents registry
   */
  componentId?: CustomComponentId;

  /**
   * Props to pass to custom component
   */
  componentProps?: CustomComponentProps;

  /**
   * Optional getter function for the setting's value.
   * Receives each domain separately so callbacks cannot mistake a partial
   * store for the complete database.
   */
  getValue?: (ctx: SettingContext) => SettingControlValue;

  /**
   * Optional setter function for the setting's value.
   * Receives a typed root setting value matching `SettingFields[SettingKey]`.
   * `SettingFields[SettingKey]`와 일치하는 타입의 루트 설정 값을 받음.
   */
  setValue?: (ctx: SettingContext, val: SettingsState[SettingKey]) => void;

  /**
   * Optional callback fired when the value changes (useful for side-effects like CSS updates)
   */
  onChange?: (val: SettingsState[SettingKey], ctx: SettingContext) => void;
}

/**
 * Category definition for grouping settings
 */
export interface SettingCategory {
  id: string;
  labelKey: string;
  icon?: string;
  items: SettingItem[];
}
