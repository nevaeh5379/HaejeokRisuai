import { isCapacitorAndroid, isTauriWindows } from "../core/platform";
import { applyAndroidDynamicPalette } from "../android/androidNativeIntegration";
import { ensureFluentWindowsBackdrop } from "../desktop/windowsTransparency";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

export type UITheme = "default" | "windows" | "android";

export const FLUENT_FONT_STACK =
  '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, "Segoe UI Emoji", system-ui, sans-serif';

/**
 * Returns the currently applied UI Theme from the document root classes.
 * 문서 루트 클래스에서 현재 적용된 UI 테마를 반환합니다.
 */
export function getUITheme(): UITheme {
  if (typeof document === "undefined") return "default";
  const classes = document.documentElement.classList;
  if (classes.contains("theme-windows-fluent")) return "windows";
  if (classes.contains("theme-android-material")) return "android";
  return "default";
}

/**
 * Checks whether the Windows 11 Fluent UI Theme is active.
 * Windows 11 Fluent UI 테마가 활성화되어 있는지 확인합니다.
 */
export function isWindowsFluentTheme(): boolean {
  return getUITheme() === "windows";
}

/**
 * Applies the specified (or persisted) UI Theme across the application DOM.
 * 지정된(또는 저장된) UI 테마를 애플리케이션 DOM 전체에 적용합니다.
 *
 * @param theme - Optional explicit theme overriding the persisted setting. 저장된 설정을 덮어쓰는 선택적 명시 테마입니다.
 */
export async function applyUITheme(theme?: string): Promise<void> {
  if (typeof document === "undefined") return;

  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "uiTheme",
    "colorScheme",
    "font",
  ]);
  const requestedTheme = theme ?? settings.uiTheme;
  const targetTheme: UITheme =
    requestedTheme === "windows"
      ? "windows"
      : requestedTheme === "android"
        ? "android"
        : "default";
  const isWindows = targetTheme === "windows";
  const isAndroid = targetTheme === "android" && isCapacitorAndroid;

  document.documentElement.classList.toggle("theme-windows-fluent", isWindows);
  document.documentElement.classList.toggle(
    "theme-android-material",
    isAndroid,
  );

  const root = document.querySelector(":root") as HTMLElement | null;
  const isDark = settings.colorScheme?.type !== "light";

  document.documentElement.classList.toggle(
    "theme-windows-fluent-dark",
    isWindows && isDark,
  );
  document.documentElement.classList.toggle(
    "theme-windows-fluent-light",
    isWindows && !isDark,
  );
  document.documentElement.classList.toggle(
    "theme-android-material-dark",
    isAndroid && isDark,
  );
  document.documentElement.classList.toggle(
    "theme-android-material-light",
    isAndroid && !isDark,
  );

  if (root && (!settings.font || settings.font === "default")) {
    if (isWindows) {
      root.style.setProperty("--risu-font-family", FLUENT_FONT_STACK);
    } else if (isAndroid) {
      root.style.setProperty(
        "--risu-font-family",
        'Roboto, "Noto Sans", system-ui, sans-serif',
      );
    } else root.style.setProperty("--risu-font-family", "Arial, sans-serif");
  }

  if (isWindows && isTauriWindows) void ensureFluentWindowsBackdrop();

  if (isAndroid) void applyAndroidDynamicPalette(isDark);
}

/**
 * Sets the active UI Theme and immediately applies it.
 * 활성 UI 테마를 설정하고 즉시 적용합니다.
 *
 * @param theme - Theme to persist and apply. 저장하고 적용할 테마입니다.
 */
export async function setUITheme(theme: UITheme): Promise<void> {
  const sql = await getSqlStorage();
  await sql.setting.set("uiTheme", theme);
  await applyUITheme(theme);
}
