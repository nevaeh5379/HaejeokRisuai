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
import { applyUITheme, isWindowsFluentTheme } from "./uiTheme";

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

export const ColorSchemeTypeStore = writable("dark" as "dark" | "light");

export const colorSchemePresets = colorShemes;

export const colorSchemeList = Object.keys(
  colorShemes,
) as (keyof typeof colorShemes)[];

export function getCurrentlyColorScheme(): ColorScheme["type"] {
  return get(ColorSchemeTypeStore);
}

export function isLight() {
  if (getCurrentlyColorScheme() === "light") return true;
  else return false;
}
function isColorSchemeKey(key: string): key is keyof typeof colorShemes {
  return Object.prototype.hasOwnProperty.call(colorShemes, key);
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
    } else if (isColorSchemeKey(colorScheme)) {
      await sql.setting.set(
        "colorScheme",
        safeStructuredClone(colorShemes[colorScheme]),
      );
    }

    await sql.setting.set("colorSchemeName", colorScheme);
    await updateColorScheme();
  } catch (error) {}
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
  } catch (error) {}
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

    //set css variables
    document.documentElement.style.setProperty(
      "--risu-theme-bgcolor",
      colorScheme.bgcolor,
    );
    document.documentElement.style.setProperty(
      "--risu-theme-darkbg",
      colorScheme.darkbg,
    );
    document.documentElement.style.setProperty(
      "--risu-theme-borderc",
      colorScheme.borderc,
    );
    document.documentElement.style.setProperty(
      "--risu-theme-selected",
      colorScheme.selected,
    );
    document.documentElement.style.setProperty(
      "--risu-theme-draculared",
      colorScheme.draculared,
    );
    document.documentElement.style.setProperty(
      "--risu-theme-textcolor",
      colorScheme.textcolor,
    );
    document.documentElement.style.setProperty(
      "--risu-theme-textcolor2",
      colorScheme.textcolor2,
    );
    document.documentElement.style.setProperty(
      "--risu-theme-darkborderc",
      colorScheme.darkBorderc,
    );
    document.documentElement.style.setProperty(
      "--risu-theme-darkbutton",
      colorScheme.darkbutton,
    );
    document.documentElement.style.colorScheme = colorScheme.type;
    document.documentElement.dataset.themeType = colorScheme.type;
    ColorSchemeTypeStore.set(colorScheme.type);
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
  } catch (error) {}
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
  } catch (error) {}
}

export async function exportColorScheme() {
  const sql = await getSqlStorage();
  const customColorScheme = await sql.setting.get("customColorScheme");
  const json = JSON.stringify(customColorScheme);
  downloadFile("colorScheme.json", json);
}

export async function importColorScheme() {
  const uarray = await selectSingleFile(["json"]);
  if (uarray == null) return;

  const string = BufferToText(uarray.data);
  try {
    const result = safeParse(colorSchemeSchema, JSON.parse(string));
    if (!result.success) {
      alertError("Invalid color scheme");
      return;
    }
    const sql = await getSqlStorage();
    await sql.setting.set("customColorScheme", result.output);
    await updateCustomColorScheme();
  } catch (e) {
    alertError("Invalid color scheme");
    return;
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
  const root = document.querySelector(":root") as HTMLElement;
  if (!root) return;

  const isFluent =
    isWindowsFluentTheme() ||
    isFluentColorScheme(settings.colorSchemeName);
  const textTheme = get(isLite) ? "standard" : settings.textTheme;
  const colorScheme = get(isLite)
    ? "dark"
    : (settings.colorScheme?.type ?? "dark");
  switch (textTheme) {
    case "standard": {
      if (isFluent) {
        if (colorScheme === "dark") {
          root.style.setProperty("--FontColorStandard", "#ffffff");
          root.style.setProperty("--FontColorItalic", "#c8c8c8");
          root.style.setProperty("--FontColorBold", "#ffffff");
          root.style.setProperty("--FontColorItalicBold", "#c8c8c8");
          root.style.setProperty("--FontColorQuote1", "#60cdff");
          root.style.setProperty("--FontColorQuote2", "#fce100");
        } else {
          root.style.setProperty("--FontColorStandard", "#1b1b1b");
          root.style.setProperty("--FontColorItalic", "#5d5d5d");
          root.style.setProperty("--FontColorBold", "#1b1b1b");
          root.style.setProperty("--FontColorItalicBold", "#5d5d5d");
          root.style.setProperty("--FontColorQuote1", "#005fb8");
          root.style.setProperty("--FontColorQuote2", "#c42b1c");
        }
      } else if (colorScheme === "dark") {
        root.style.setProperty("--FontColorStandard", "#fafafa");
        root.style.setProperty("--FontColorItalic", "#8C8D93");
        root.style.setProperty("--FontColorBold", "#fafafa");
        root.style.setProperty("--FontColorItalicBold", "#8C8D93");
        root.style.setProperty("--FontColorQuote1", "#8BE9FD");
        root.style.setProperty("--FontColorQuote2", "#FFB86C");
      } else {
        root.style.setProperty("--FontColorStandard", "#0f172a");
        root.style.setProperty("--FontColorItalic", "#64748b");
        root.style.setProperty("--FontColorBold", "#0f172a");
        root.style.setProperty("--FontColorItalicBold", "#64748b");
        root.style.setProperty("--FontColorQuote1", "#1d4ed8");
        root.style.setProperty("--FontColorQuote2", "#c2410c");
      }
      break;
    }
    case "highcontrast": {
      if (colorScheme === "dark") {
        root.style.setProperty("--FontColorStandard", "#f8f8f2");
        root.style.setProperty("--FontColorItalic", "#F1FA8C");
        root.style.setProperty("--FontColorBold", "#8BE9FD");
        root.style.setProperty("--FontColorItalicBold", "#FFB86C");
        root.style.setProperty("--FontColorQuote1", "#8BE9FD");
        root.style.setProperty("--FontColorQuote2", "#FFB86C");
      } else {
        root.style.setProperty("--FontColorStandard", "#020617");
        root.style.setProperty("--FontColorItalic", "#475569");
        root.style.setProperty("--FontColorBold", "#020617");
        root.style.setProperty("--FontColorItalicBold", "#475569");
        root.style.setProperty("--FontColorQuote1", "#1e40af");
        root.style.setProperty("--FontColorQuote2", "#9a3412");
      }
      break;
    }
    case "custom": {
      const customTextTheme = settings.customTextTheme;
      if (!customTextTheme) break;
      root.style.setProperty(
        "--FontColorStandard",
        customTextTheme.FontColorStandard,
      );
      root.style.setProperty(
        "--FontColorItalic",
        customTextTheme.FontColorItalic,
      );
      root.style.setProperty(
        "--FontColorBold",
        customTextTheme.FontColorBold,
      );
      root.style.setProperty(
        "--FontColorItalicBold",
        customTextTheme.FontColorItalicBold,
      );
      root.style.setProperty(
        "--FontColorQuote1",
        customTextTheme.FontColorQuote1 ?? "#8BE9FD",
      );
      root.style.setProperty(
        "--FontColorQuote2",
        customTextTheme.FontColorQuote2 ?? "#FFB86C",
      );
      break;
    }
  }

  switch (settings.font ?? "default") {
    case "default": {
      if (isFluent) {
        root.style.setProperty(
          "--risu-font-family",
          '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, "Segoe UI Emoji", system-ui, sans-serif',
        );
      } else root.style.setProperty("--risu-font-family", "Arial, sans-serif");

      break;
    }
    case "timesnewroman": {
      root.style.setProperty("--risu-font-family", "Times New Roman, serif");
      break;
    }
    case "custom": {
      root.style.setProperty("--risu-font-family", settings.customFont ?? "");
      break;
    }
  }

  if (!get(SafeModeStore)) CustomCSSStore.set(settings.customCSS ?? "");
  else CustomCSSStore.set("");
}
