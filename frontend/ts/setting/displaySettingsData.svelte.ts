/**
 * Display Settings Data
 *
 * Data-driven definition for DisplaySettings page.
 */

import type { SettingItem } from "./types";
import { updateAnimationSpeed } from "../gui/animation";
import { displayOtherSettingsItems } from "./displaySettingsDataOther";

export { displayOtherSettingsItems };
import { guiSizeText, updateGuisize } from "../gui/guisize";
import { updateColorScheme, updateTextThemeAndCSS } from "../gui/colorscheme";
import { applyUITheme } from "../gui/uiTheme";
import { isCapacitorAndroid, isTauriMacOS } from "../core/platform";
import { CustomGUISettingMenuStore } from "../core/stores.svelte";

/**
 * Formats the asset width slider value as display text.
 * 에셋 너비 슬라이더 값을 표시 텍스트로 형식화함.
 *
 * @param value - Width value in rem, or -1 for unlimited. / rem 단위 너비 값 또는 무제한(-1).
 * @returns The display text. / 표시 텍스트.
 */
function assetWidthLabel(value: number): string {
  if (value === -1) return "Unlimited";
  if (value === 0) return "Hidden";
  return `${value.toFixed(1)} rem`;
}

export const displayThemeSettingsItems: SettingItem[] = [
  {
    id: "display.uiTheme",
    type: "select",
    labelKey: "uiTheme",
    helpKey: "uiThemeDesc",
    bindKey: "uiTheme",
    onChange: () => {
      void applyUITheme();
      void updateColorScheme();
    },
    options: {
      selectOptions: [
        {
          value: "default",
          labelKey: "uiThemeDefault",
          label: "Default Theme",
        },
        {
          value: "windows",
          labelKey: "uiThemeWindows",
          label: "Windows 11 Fluent Theme",
        },
        ...(isCapacitorAndroid
          ? [
              {
                value: "android",
                labelKey: "uiThemeAndroid" as const,
                label: "Android Material Theme",
              },
            ]
          : []),
      ],
    },
    keywords: ["theme", "ui", "windows", "fluent"],
  },
  {
    id: "display.theme",
    type: "select",
    labelKey: "chatTheme",
    bindKey: "theme",
    classes: "mt-4",
    options: {
      selectOptions: [
        { value: "", label: "Standard Risu" },
        { value: "waifu", label: "Waifulike" },
        { value: "mobilechat", label: "Mobile Chat" },
        { value: "cardboard", label: "CardBoard" },
        { value: "customHTML", label: "Custom HTML" },
      ],
    },
    keywords: ["theme", "gui", "layout"],
  },
  {
    id: "display.customGui",
    type: "button",
    labelKey: "defineCustomGUI",
    condition: (ctx) => ctx.db.theme === "custom",
    options: {
      onClick: () => CustomGUISettingMenuStore.set(true),
    },
    keywords: ["custom", "gui"],
  },
  {
    id: "display.guiHTML",
    type: "textarea",
    labelKey: "chatHTML",
    helpKey: "chatHTML",
    bindKey: "guiHTML",
    condition: (ctx) => ctx.db.theme === "customHTML",
    options: {
      popupLanguage: "html",
    },
    keywords: ["custom", "html", "chat"],
  },
  {
    id: "display.waifuWidth",
    type: "slider",
    labelKey: "waifuWidth",
    bindKey: "waifuWidth",
    condition: (ctx) => ctx.db.theme === "waifu",
    options: {
      min: 50,
      max: 200,
      customText: (value) => `${value}%`,
    },
    classes: "mt-4",
    keywords: ["waifu", "width"],
  },
  {
    id: "display.waifuWidth2",
    type: "slider",
    labelKey: "waifuWidth2",
    bindKey: "waifuWidth2",
    condition: (ctx) => ctx.db.theme === "waifu",
    options: {
      min: 20,
      max: 150,
      customText: (value) => `${value}%`,
    },
    classes: "mt-4",
    keywords: ["waifu", "width"],
  },
  {
    id: "display.colorScheme",
    type: "custom",
    componentId: "ColorSchemeSelect",
    keywords: ["color", "scheme", "theme"],
  },
  {
    id: "display.customColorScheme",
    type: "custom",
    componentId: "CustomColorSchemeEditor",
    condition: (ctx) => ctx.db.colorSchemeName === "custom",
    keywords: ["custom", "color", "scheme"],
  },
  {
    id: "display.textTheme",
    type: "select",
    labelKey: "textColor",
    bindKey: "textTheme",
    classes: "mt-4",
    onChange: () => { void updateTextThemeAndCSS(); },
    options: {
      selectOptions: [
        { value: "standard", labelKey: "classicRisu" },
        { value: "highcontrast", labelKey: "highcontrast" },
        { value: "custom", label: "Custom" },
      ],
    },
    keywords: ["text", "color", "theme"],
  },
  {
    id: "display.customTextTheme",
    type: "custom",
    componentId: "CustomTextThemeEditor",
    condition: (ctx) => ctx.db.textTheme === "custom",
    keywords: ["custom", "text", "color", "theme"],
  },
  {
    id: "display.font",
    type: "select",
    labelKey: "font",
    bindKey: "font",
    classes: "mt-4",
    onChange: () => { void updateTextThemeAndCSS(); },
    options: {
      selectOptions: [
        { value: "default", label: "Default" },
        { value: "timesnewroman", label: "Times New Roman" },
        { value: "custom", label: "Custom" },
      ],
    },
    keywords: ["font", "typeface"],
  },
  {
    id: "display.customFont",
    type: "text",
    fallbackLabel: "",
    bindKey: "customFont",
    condition: (ctx) => ctx.db.font === "custom",
    onChange: () => { void updateTextThemeAndCSS(); },
    keywords: ["font", "custom"],
  },
  {
    id: "display.autoColorAdapt",
    type: "check",
    labelKey: "autoColorAdapt",
    helpKey: "autoColorAdaptHelp",
    fallbackLabel: "Auto-adapt Bot Style Colors",
    bindKey: "autoColorAdapt",
    classes: "mt-4",
    keywords: ["color", "adapt", "theme", "light", "dark"],
  },
  {
    id: "display.colorAdaptEngine",
    type: "select",
    labelKey: "colorAdaptEngine",
    fallbackLabel: "Color Adaptation Engine",
    bindKey: "colorAdaptEngine",
    condition: (ctx) => !!ctx.db.autoColorAdapt,
    classes: "mt-2",
    options: {
      selectOptions: [
        { value: "oklch", label: "OKLCH (Perceptual Lightness Inversion)" },
        { value: "colord", label: "Colord (Adaptive Contrast)" },
        { value: "leonardo", label: "Adobe Leonardo (Target Contrast Ratio)" },
        { value: "darkreader", label: "DarkReader Style (Matrix Inversion)" },
      ],
    },
    keywords: ["color", "engine", "adapt"],
  },
  {
    id: "display.macosSidebarTransparency",
    type: "check",
    labelKey: "useMacosSidebarTransparency",
    bindKey: "macosSidebarTransparency",
    condition: () => isTauriMacOS,
    classes: "mt-4",
    keywords: [
      "macos",
      "sidebar",
      "transparency",
      "vibrancy",
      "opacity",
      "사이드바",
      "투명도",
      "반투명",
    ],
  },
  {
    id: "display.macosNativeSidebarBlur",
    type: "check",
    labelKey: "macosNativeSidebarBlur",
    helpKey: "macosNativeSidebarBlurHelp",
    bindKey: "macosNativeSidebarBlur",
    condition: (ctx) =>
      isTauriMacOS && (ctx.db.macosSidebarTransparency ?? true),
    classes: "mt-2",
    keywords: [
      "macos",
      "sidebar",
      "blur",
      "vibrancy",
      "liquid glass",
      "사이드바",
      "블러",
    ],
  },
  {
    id: "display.macosSidebarOpacity",
    type: "slider",
    labelKey: "macosSidebarOpacity",
    bindKey: "macosSidebarOpacity",
    condition: (ctx) =>
      isTauriMacOS && (ctx.db.macosSidebarTransparency ?? true),
    classes: "mt-2 block text-sm",
    options: {
      min: 0,
      max: 100,
      step: 1,
      customText: (value) => `${value}%`,
    },
    keywords: [
      "macos",
      "sidebar",
      "transparency",
      "opacity",
      "사이드바",
      "투명도",
      "불투명도",
    ],
  },
];

export const displaySizeSettingsItems: SettingItem[] = [
  {
    id: "display.chatLimitSize",
    type: "slider",
    labelKey: "chatLimitSize",
    bindKey: "chatLimitSize",
    options: {
      min: -1,
      max: 2,
      step: 1,
      customText: (value) => {
        switch (value) {
          case -1:
            return "Unlimited";
          case 0:
            return "Small";
          case 1:
            return "Normal";
          case 2:
            return "Huge";
          default:
            return "Unlimited";
        }
      },
    },
    keywords: ["chat", "size", "limit"],
  },
  {
    id: "display.zoomsize",
    type: "slider",
    labelKey: "UISize",
    bindKey: "zoomsize",
    classes: "mt-4",
    options: { min: 50, max: 200 },
    keywords: ["ui", "size", "zoom"],
  },
  {
    id: "display.lineHeight",
    type: "slider",
    labelKey: "lineHeight",
    bindKey: "lineHeight",
    options: { min: 0.5, max: 3, step: 0.05, fixed: 2 },
    keywords: ["line", "height", "spacing"],
  },
  {
    id: "display.iconsize",
    type: "slider",
    labelKey: "iconSize",
    bindKey: "iconsize",
    options: { min: 50, max: 200 },
    keywords: ["icon", "size"],
  },
  {
    id: "display.textAreaSize",
    type: "slider",
    labelKey: "textAreaSize",
    bindKey: "textAreaSize",
    onChange: () => { void updateGuisize(); },
    options: {
      min: -5,
      max: 5,
      customText: (value) => guiSizeText(value),
    },
    keywords: ["textarea", "input", "size"],
  },
  {
    id: "display.textAreaTextSize",
    type: "slider",
    labelKey: "textAreaTextSize",
    bindKey: "textAreaTextSize",
    onChange: () => { void updateGuisize(); },
    options: {
      min: 0,
      max: 3,
      customText: (value) => guiSizeText(value),
    },
    keywords: ["textarea", "text", "size"],
  },
  {
    id: "display.sideBarSize",
    type: "slider",
    labelKey: "sideBarSize",
    bindKey: "sideBarSize",
    onChange: () => { void updateGuisize(); },
    options: {
      min: 0,
      max: 3,
      customText: (value) => guiSizeText(value),
    },
    keywords: ["sidebar", "size"],
  },
  {
    id: "display.assetWidth",
    type: "slider",
    labelKey: "assetWidth",
    bindKey: "assetWidth",
    options: {
      min: -1,
      max: 40,
      step: 1,
      customText: (value) => assetWidthLabel(value),
    },
    keywords: ["asset", "width"],
  },
  {
    id: "display.animationSpeed",
    type: "slider",
    labelKey: "animationSpeed",
    bindKey: "animationSpeed",
    onChange: () => { void updateAnimationSpeed(); },
    options: { min: 0, max: 1, step: 0.05, fixed: 2 },
    keywords: ["animation", "speed"],
  },
  {
    id: "display.memoryLimitThickness",
    type: "slider",
    labelKey: "memoryLimitThickness",
    bindKey: "memoryLimitThickness",
    condition: (ctx) => !!ctx.db.showMemoryLimit,
    options: { min: 1, max: 500, step: 1 },
    keywords: ["memory", "limit", "thickness"],
  },
  {
    id: "display.settingsCloseButtonSize",
    type: "slider",
    labelKey: "settingsCloseButtonSize",
    helpKey: "settingsCloseButtonSize",
    bindKey: "settingsCloseButtonSize",
    options: { min: 16, max: 48, step: 1 },
    keywords: ["settings", "close", "button", "size"],
  },
];


export const displaySettingsItems: SettingItem[] = [
  ...displayThemeSettingsItems,
  ...displaySizeSettingsItems,
  ...displayOtherSettingsItems,
];
