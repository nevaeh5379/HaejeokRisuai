import { get, writable } from "svelte/store";
import { safeParse } from "valibot";

import { downloadFile } from "../core/globalApi.svelte";
import { BufferToText, selectSingleFile } from "../util/util";
import { alertError } from "./alert";
import { isLite } from "../core/lite";
import { CustomCSSStore, SafeModeStore } from "../core/stores.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import {
  isCapacitorAndroid,
  isTauriLinux,
  isTauriMacOS,
  isTauriWindows,
} from "../core/platform";
import { syncAndroidSystemBars } from "../android/androidNativeIntegration";
import { applyLinuxDecorationAlpha } from "../desktop/linuxWindowIntegration";
import { ensureFluentWindowsBackdrop } from "../desktop/windowsTransparency";
import {
  applyUITheme,
  FLUENT_FONT_STACK,
  isWindowsFluentTheme,
} from "./uiTheme";

import {
  colorSchemeSchema,
  defaultColorScheme,
  type ColorScheme,
} from "@risuai/protocol/domain/colorScheme.ts";
export {
  defaultColorScheme,
  type ColorScheme,
} from "@risuai/protocol/domain/colorScheme.ts";

async function syncTauriNativeAppearance(colorScheme: ColorScheme) {
  if (!isTauriLinux && !isTauriMacOS && !isTauriWindows) return;

  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const nativeAppearance = invoke("set_risu_native_appearance", {
      appearance: colorScheme.type,
    });

    if (isTauriLinux) {
      const [, decorationAlpha] = await Promise.all([
        nativeAppearance,
        invoke<number | null>("set_linux_decoration_colors", {
          background: colorScheme.darkbg,
          foreground: colorScheme.textcolor,
          inactiveForeground: colorScheme.textcolor2,
          accent: colorScheme.selected,
          negative: colorScheme.draculared,
        }),
      ]);
      applyLinuxDecorationAlpha(decorationAlpha);
    } else await nativeAppearance;
  } catch (error) {
    console.warn(
      "Failed to sync native Tauri appearance with Risu theme:",
      error,
    );
  }
}

const colorShemes = {
  default: defaultColorScheme,
  dark: {
    bgcolor: "#1a1a1a",
    darkbg: "#141414",
    borderc: "#525252",
    selected: "#3d3d3d",
    draculared: "#ff5555",
    textcolor: "#f5f5f5",
    textcolor2: "#a3a3a3",
    darkBorderc: "#404040",
    darkbutton: "#2e2e2e",
    type: "dark",
  },
  light: {
    bgcolor: "#fafafa",
    darkbg: "#F5F5F5",
    borderc: "#d4d4d4",
    selected: "#e0e0e0",
    draculared: "#ff5555",
    textcolor: "#171717",
    textcolor2: "#737373",
    darkBorderc: "transparent",
    darkbutton: "#e5e7eb",
    type: "light",
  },
  cherry: {
    bgcolor: "#450a0a",
    darkbg: "#7f1d1d",
    borderc: "#ea580c",
    selected: "#d97706",
    draculared: "#ff5555",
    textcolor: "#f8f8f2",
    textcolor2: "#fca5a5",
    darkBorderc: "#92400e",
    darkbutton: "#b45309",
    type: "dark",
  },
  galaxy: {
    bgcolor: "#0f172a",
    darkbg: "#1f2a48",
    borderc: "#8be9fd",
    selected: "#457b9d",
    draculared: "#ff5555",
    textcolor: "#f8f8f2",
    textcolor2: "#8be9fd",
    darkBorderc: "#457b9d",
    darkbutton: "#1f2a48",
    type: "dark",
  },
  nature: {
    bgcolor: "#1b4332",
    darkbg: "#2d6a4f",
    borderc: "#a8dadc",
    selected: "#4d908e",
    draculared: "#ff5555",
    textcolor: "#f8f8f2",
    textcolor2: "#4d908e",
    darkBorderc: "#457b9d",
    darkbutton: "#2d6a4f",
    type: "dark",
  },
  ocean: {
    bgcolor: "#0b1f2a",
    darkbg: "#08202b",
    borderc: "#38bdf8",
    selected: "#164e63",
    draculared: "#fb7185",
    textcolor: "#e6f6fb",
    textcolor2: "#8fc7d5",
    darkBorderc: "#155e75",
    darkbutton: "#0f3a4a",
    type: "dark",
  },
  aurora: {
    bgcolor: "#10201c",
    darkbg: "#152a24",
    borderc: "#5eead4",
    selected: "#315c52",
    draculared: "#fb7185",
    textcolor: "#ecfdf5",
    textcolor2: "#a7f3d0",
    darkBorderc: "#2f6f63",
    darkbutton: "#21443c",
    type: "dark",
  },
  twilight: {
    bgcolor: "#171324",
    darkbg: "#201936",
    borderc: "#c084fc",
    selected: "#3b2a5a",
    draculared: "#f43f5e",
    textcolor: "#f8f5ff",
    textcolor2: "#c4b5fd",
    darkBorderc: "#4c3575",
    darkbutton: "#2e2348",
    type: "dark",
  },
  realblack: {
    bgcolor: "#000000",
    darkbg: "#000000",
    borderc: "#6272a4",
    selected: "#44475a",
    draculared: "#ff5555",
    textcolor: "#f8f8f2",
    textcolor2: "#64748b",
    darkBorderc: "#4b5563",
    darkbutton: "#374151",
    type: "dark",
  },
  "monokai-light": {
    bgcolor: "#f8f8f2",
    darkbg: "#e8e8e3",
    borderc: "#75715e",
    selected: "#d8d8d0",
    draculared: "#f92672",
    textcolor: "#272822",
    textcolor2: "#75715e",
    darkBorderc: "#c0c0b8",
    darkbutton: "#d0d0c8",
    type: "light",
  },
  "monokai-black": {
    bgcolor: "#272822",
    darkbg: "#1e1f1a",
    borderc: "#75715e",
    selected: "#3e3d32",
    draculared: "#f92672",
    textcolor: "#f8f8f2",
    textcolor2: "#a6a68a",
    darkBorderc: "#3e3d32",
    darkbutton: "#3e3d32",
    type: "dark",
  },
  "sky-light": {
    bgcolor: "#f6fbff",
    darkbg: "#e8f3fb",
    borderc: "#0284c7",
    selected: "#d7ecf8",
    draculared: "#e11d48",
    textcolor: "#0f172a",
    textcolor2: "#516174",
    darkBorderc: "#b7d7ea",
    darkbutton: "#dbeafe",
    type: "light",
  },
  "sage-light": {
    bgcolor: "#f7faf5",
    darkbg: "#e8f0e6",
    borderc: "#3f6212",
    selected: "#d9e8d3",
    draculared: "#dc2626",
    textcolor: "#1f2933",
    textcolor2: "#586a52",
    darkBorderc: "#b7c9ad",
    darkbutton: "#dce8d6",
    type: "light",
  },
  "lavender-light": {
    bgcolor: "#f8f7ff",
    darkbg: "#ede9fe",
    borderc: "#6d28d9",
    selected: "#ddd6fe",
    draculared: "#e11d48",
    textcolor: "#1e1b4b",
    textcolor2: "#5b5680",
    darkBorderc: "#c4b5fd",
    darkbutton: "#e0e7ff",
    type: "light",
  },
  "slate-light": {
    bgcolor: "#f8fafc",
    darkbg: "#e2e8f0",
    borderc: "#334155",
    selected: "#cbd5e1",
    draculared: "#dc2626",
    textcolor: "#020617",
    textcolor2: "#475569",
    darkBorderc: "#94a3b8",
    darkbutton: "#cbd5e1",
    type: "light",
  },
  lite: {
    bgcolor: "#1f2937",
    darkbg: "#1C2533",
    borderc: "#475569",
    selected: "#475569",
    draculared: "#ff5555",
    textcolor: "#f8f8f2",
    textcolor2: "#64748b",
    darkBorderc: "#030712",
    darkbutton: "#374151",
    type: "dark",
  },
  "fluent-dark": {
    bgcolor: "#2b2b2b",
    darkbg: "#202020",
    borderc: "#60cdff",
    selected: "#383838",
    draculared: "#ff99a4",
    textcolor: "#ffffff",
    textcolor2: "#a0a0a0",
    darkBorderc: "#3c3c3c",
    darkbutton: "#323232",
    type: "dark",
  },
  "fluent-light": {
    bgcolor: "#ffffff",
    darkbg: "#f3f3f3",
    borderc: "#0067c0",
    selected: "#e8e8e8",
    draculared: "#c42b1c",
    textcolor: "#1b1b1b",
    textcolor2: "#5d5d5d",
    darkBorderc: "#e0e0e0",
    darkbutton: "#f9f9f9",
    type: "light",
  },
} as const;

export function isFluentColorScheme(name?: string | null): boolean {
  return name === "fluent-dark" || name === "fluent-light";
}

export const ColorSchemeTypeStore = writable<"dark" | "light">("dark");

export const colorSchemePresets = colorShemes;

/**
 * Explicit list of every built-in color scheme name.
 * 모든 내장 컬러 스킴 이름의 명시적 목록입니다.
 */
const COLOR_SCHEME_NAMES = [
  "default",
  "dark",
  "light",
  "cherry",
  "galaxy",
  "nature",
  "ocean",
  "aurora",
  "twilight",
  "realblack",
  "monokai-light",
  "monokai-black",
  "sky-light",
  "sage-light",
  "lavender-light",
  "slate-light",
  "lite",
  "fluent-dark",
  "fluent-light",
] as const;

export const colorSchemeList: (keyof typeof colorShemes)[] = [
  ...COLOR_SCHEME_NAMES,
];

export function getCurrentlyColorScheme(): ColorScheme["type"] {
  return get(ColorSchemeTypeStore);
}

export function isLight() {
  return getCurrentlyColorScheme() === "light";
}

export async function changeColorScheme(colorScheme: string) {
  try {
    const sql = await getSqlStorage();
    if (colorScheme === "custom") {
      const customColorScheme = await sql.setting.get("customColorScheme");
      await sql.setting.set(
        "colorScheme",
        safeStructuredClone(customColorScheme ?? defaultColorScheme),
      );
    } else {
      const name = COLOR_SCHEME_NAMES.find(
        (candidate) => candidate === colorScheme,
      );
      if (name) {
        await sql.setting.set(
          "colorScheme",
          safeStructuredClone(colorShemes[name]),
        );
      }
    }

    await sql.setting.set("colorSchemeName", colorScheme);
    await updateColorScheme();
  } catch {
    // Keep the previous scheme when persistence fails.
  }
}

export async function updateCustomColorScheme() {
  try {
    const sql = await getSqlStorage();
    const customColorScheme = await sql.setting.get("customColorScheme");
    await sql.setting.set(
      "colorScheme",
      safeStructuredClone(customColorScheme ?? defaultColorScheme),
    );
    await sql.setting.set("colorSchemeName", "custom");
    await updateColorScheme();
  } catch {
    // Keep the previous scheme when persistence fails.
  }
}

/**
 * Maps theme CSS variable names to color scheme fields.
 * 테마 CSS 변수 이름을 컬러 스킴 필드에 매핑합니다.
 */
const THEME_CSS_VARIABLES: [string, keyof ColorScheme][] = [
  ["--risu-theme-bgcolor", "bgcolor"],
  ["--risu-theme-darkbg", "darkbg"],
  ["--risu-theme-borderc", "borderc"],
  ["--risu-theme-selected", "selected"],
  ["--risu-theme-draculared", "draculared"],
  ["--risu-theme-textcolor", "textcolor"],
  ["--risu-theme-textcolor2", "textcolor2"],
  ["--risu-theme-darkborderc", "darkBorderc"],
  ["--risu-theme-darkbutton", "darkbutton"],
];

/**
 * Applies a color scheme to theme CSS variables and document metadata.
 * 컬러 스킴을 테마 CSS 변수와 문서 메타데이터에 적용합니다.
 *
 * @param colorScheme - Scheme to apply. 적용할 스킴입니다.
 */
function applyColorSchemeCssVariables(colorScheme: ColorScheme): void {
  for (const [cssVar, field] of THEME_CSS_VARIABLES) {
    document.documentElement.style.setProperty(cssVar, colorScheme[field]);
  }
  document.documentElement.style.colorScheme = colorScheme.type;
  document.documentElement.dataset.themeType = colorScheme.type;
  ColorSchemeTypeStore.set(colorScheme.type);
}

export async function updateColorScheme() {
  try {
    const sql = await getSqlStorage();
    const settings = await sql.setting.getMany([
      "colorScheme",
      "colorSchemeName",
    ]);

    let colorScheme = settings.colorScheme;

    if (colorScheme == null) {
      colorScheme = safeStructuredClone(defaultColorScheme);
    }

    if (get(isLite)) colorScheme = safeStructuredClone(colorShemes.lite);

    applyColorSchemeCssVariables(colorScheme);
    if (isCapacitorAndroid) {
      void syncAndroidSystemBars(colorScheme.type === "dark");
    }

    await applyUITheme();
    const isFluent =
      isWindowsFluentTheme() ||
      isFluentColorScheme(settings.colorSchemeName);
    if (isFluent && isTauriWindows) void ensureFluentWindowsBackdrop();

    void syncTauriNativeAppearance(colorScheme);
    await updateTextThemeAndCSS();
  } catch {
    // Keep the previous scheme when hydration fails.
  }
}

export async function changeColorSchemeType(type: "light" | "dark") {
  try {
    const sql = await getSqlStorage();
    const storedColorScheme = await sql.setting.get("customColorScheme");
    const customColorScheme = safeStructuredClone(
      storedColorScheme ?? defaultColorScheme,
    );
    customColorScheme.type = type;
    await sql.setting.set("customColorScheme", customColorScheme);
    await updateCustomColorScheme();
    await updateTextThemeAndCSS();
  } catch {
    // Keep the previous scheme when persistence fails.
  }
}

export async function exportColorScheme() {
  const sql = await getSqlStorage();
  const customColorScheme = await sql.setting.get("customColorScheme");
  const json = JSON.stringify(customColorScheme);
  await downloadFile("colorScheme.json", json);
}

export async function importColorScheme() {
  const uarray = await selectSingleFile(["json"]);
  if (uarray == null) return;

  const string = BufferToText(uarray.data);
  try {
    const result = safeParse(colorSchemeSchema, JSON.parse(string));
    if (!result.success) {
      void alertError("Invalid color scheme");
      return;
    }
    const sql = await getSqlStorage();
    await sql.setting.set("customColorScheme", result.output);
    await updateCustomColorScheme();
  } catch {
    void alertError("Invalid color scheme");
    return;
  }
}

/**
 * Six font color values applied as `--FontColor*` CSS variables.
 * `--FontColor*` CSS 변수로 적용되는 여섯 가지 글꼴 색상 값입니다.
 */
interface FontColorPalette {
  standard: string;
  italic: string;
  bold: string;
  italicBold: string;
  quote1: string;
  quote2: string;
}

const FLUENT_DARK_PALETTE: FontColorPalette = {
  standard: "#ffffff",
  italic: "#c8c8c8",
  bold: "#ffffff",
  italicBold: "#c8c8c8",
  quote1: "#60cdff",
  quote2: "#fce100",
};
const FLUENT_LIGHT_PALETTE: FontColorPalette = {
  standard: "#1b1b1b",
  italic: "#5d5d5d",
  bold: "#1b1b1b",
  italicBold: "#5d5d5d",
  quote1: "#005fb8",
  quote2: "#c42b1c",
};
const STANDARD_DARK_PALETTE: FontColorPalette = {
  standard: "#fafafa",
  italic: "#8C8D93",
  bold: "#fafafa",
  italicBold: "#8C8D93",
  quote1: "#8BE9FD",
  quote2: "#FFB86C",
};
const STANDARD_LIGHT_PALETTE: FontColorPalette = {
  standard: "#0f172a",
  italic: "#64748b",
  bold: "#0f172a",
  italicBold: "#64748b",
  quote1: "#1d4ed8",
  quote2: "#c2410c",
};
const HIGH_CONTRAST_DARK_PALETTE: FontColorPalette = {
  standard: "#f8f8f2",
  italic: "#F1FA8C",
  bold: "#8BE9FD",
  italicBold: "#FFB86C",
  quote1: "#8BE9FD",
  quote2: "#FFB86C",
};
const HIGH_CONTRAST_LIGHT_PALETTE: FontColorPalette = {
  standard: "#020617",
  italic: "#475569",
  bold: "#020617",
  italicBold: "#475569",
  quote1: "#1e40af",
  quote2: "#9a3412",
};

/**
 * Writes a font color palette to the `--FontColor*` CSS variables.
 * 글꼴 색상 팔레트를 `--FontColor*` CSS 변수에 기록합니다.
 *
 * @param root - Document root element. 문서 루트 요소입니다.
 * @param palette - Palette to write. 기록할 팔레트입니다.
 */
function applyFontPalette(root: HTMLElement, palette: FontColorPalette): void {
  root.style.setProperty("--FontColorStandard", palette.standard);
  root.style.setProperty("--FontColorItalic", palette.italic);
  root.style.setProperty("--FontColorBold", palette.bold);
  root.style.setProperty("--FontColorItalicBold", palette.italicBold);
  root.style.setProperty("--FontColorQuote1", palette.quote1);
  root.style.setProperty("--FontColorQuote2", palette.quote2);
}

/**
 * Resolves the palette for the standard text theme.
 * 표준 텍스트 테마에 사용되는 팔레트를 해결합니다.
 *
 * @param isFluent - Fluent theme active. Fluent 테마 활성 여부입니다.
 * @param colorScheme - Active color scheme type. 활성 컬러 스킴 종류입니다.
 * @returns Matching font color palette. 일치하는 글꼴 색상 팔레트입니다.
 */
function resolveStandardPalette(
  isFluent: boolean,
  colorScheme: "dark" | "light",
): FontColorPalette {
  if (isFluent) {
    return colorScheme === "dark"
      ? FLUENT_DARK_PALETTE
      : FLUENT_LIGHT_PALETTE;
  }
  return colorScheme === "dark"
    ? STANDARD_DARK_PALETTE
    : STANDARD_LIGHT_PALETTE;
}

/**
 * Inputs shared by the text theme application helpers.
 * 텍스트 테마 적용 헬퍼들이 공유하는 입력값입니다.
 */
interface TextThemeContext {
  root: HTMLElement;
  isFluent: boolean;
  colorScheme: "dark" | "light";
  customTextTheme:
    | {
        FontColorStandard: string;
        FontColorItalic: string;
        FontColorBold: string;
        FontColorItalicBold: string;
        FontColorQuote1: string;
        FontColorQuote2: string;
      }
    | undefined;
}

/**
 * Applies the custom text theme colors when a custom theme is stored.
 * 커스텀 텍스트 테마가 저장되어 있으면 커스텀 텍스트 테마 색상을 적용합니다.
 *
 * @param context - Shared text theme context. 공유 텍스트 테마 컨텍스트입니다.
 */
function applyCustomTextTheme(context: TextThemeContext): void {
  const customTextTheme = context.customTextTheme;
  if (!customTextTheme) return;
  context.root.style.setProperty(
    "--FontColorStandard",
    customTextTheme.FontColorStandard,
  );
  context.root.style.setProperty(
    "--FontColorItalic",
    customTextTheme.FontColorItalic,
  );
  context.root.style.setProperty(
    "--FontColorBold",
    customTextTheme.FontColorBold,
  );
  context.root.style.setProperty(
    "--FontColorItalicBold",
    customTextTheme.FontColorItalicBold,
  );
  context.root.style.setProperty(
    "--FontColorQuote1",
    customTextTheme.FontColorQuote1,
  );
  context.root.style.setProperty(
    "--FontColorQuote2",
    customTextTheme.FontColorQuote2,
  );
}

/**
 * Applies the text theme font colors for the given theme name.
 * 지정된 테마 이름에 대해 텍스트 테마 글꼴 색상을 적용합니다.
 *
 * @param textTheme - Theme name to apply. 적용할 테마 이름입니다.
 * @param context - Shared text theme context. 공유 텍스트 테마 컨텍스트입니다.
 */
function applyTextTheme(
  textTheme: string | undefined,
  context: TextThemeContext,
): void {
  switch (textTheme) {
    case "standard":
      applyFontPalette(
        context.root,
        resolveStandardPalette(context.isFluent, context.colorScheme),
      );
      break;
    case "highcontrast":
      applyFontPalette(
        context.root,
        context.colorScheme === "dark"
          ? HIGH_CONTRAST_DARK_PALETTE
          : HIGH_CONTRAST_LIGHT_PALETTE,
      );
      break;
    case "custom":
      applyCustomTextTheme(context);
      break;
  }
}

/**
 * Applies the font family CSS variable for the selected font setting.
 * 선택된 글꼴 설정에 대해 글꼴 패밀리 CSS 변수를 적용합니다.
 *
 * @param root - Document root element. 문서 루트 요소입니다.
 * @param font - Selected font name. 선택된 글꼴 이름입니다.
 * @param customFont - Custom font family string. 커스텀 글꼴 패밀리 문자열입니다.
 * @param isFluent - Fluent theme active. Fluent 테마 활성 여부입니다.
 */
function applyFontFamily(
  root: HTMLElement,
  font: string | undefined,
  customFont: string | undefined,
  isFluent: boolean,
): void {
  switch (font ?? "default") {
    case "default":
      if (isFluent) {
        root.style.setProperty("--risu-font-family", FLUENT_FONT_STACK);
      } else {
        root.style.setProperty("--risu-font-family", "Arial, sans-serif");
      }
      break;
    case "timesnewroman":
      root.style.setProperty("--risu-font-family", "Times New Roman, serif");
      break;
    case "custom":
      root.style.setProperty("--risu-font-family", customFont ?? "");
      break;
  }
}

export async function updateTextThemeAndCSS() {
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "colorSchemeName",
    "textTheme",
    "colorScheme",
    "customTextTheme",
    "font",
    "customFont",
    "customCSS",
  ]);
  const root = document.querySelector<HTMLElement>(":root");
  if (!root) return;

  const isFluent =
    isWindowsFluentTheme() ||
    isFluentColorScheme(settings.colorSchemeName);
  const textTheme = get(isLite) ? "standard" : settings.textTheme;
  const colorScheme = get(isLite)
    ? "dark"
    : (settings.colorScheme?.type ?? "dark");
  applyTextTheme(textTheme, {
    root,
    isFluent,
    colorScheme,
    customTextTheme: settings.customTextTheme,
  });
  applyFontFamily(root, settings.font, settings.customFont, isFluent);

  if (!get(SafeModeStore)) CustomCSSStore.set(settings.customCSS ?? "");
  else CustomCSSStore.set("");
}
