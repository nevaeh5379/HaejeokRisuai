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
 * Maps a requested theme string to the supported UI theme, defaulting to
 * "default" for unknown values.
 * 요청된 테마 문자열을 지원되는 UI 테마로 매핑하며, 알 수 없는 값은
 * "default"로 처리합니다.
 *
 * @param requestedTheme - Raw theme string. 원본 테마 문자열입니다.
 * @returns Resolved UI theme. 해결된 UI 테마입니다.
 */
function resolveUITheme(requestedTheme: string | undefined): UITheme {
  if (requestedTheme === "windows") return "windows";
  if (requestedTheme === "android") return "android";
  return "default";
}

/**
 * Toggles the theme and dark/light variant classes on the document element.
 * 문서 요소에서 테마 및 다크/라이트 변형 클래스를 토글합니다.
 *
 * @param isWindows - Fluent Windows theme active. Fluent Windows 테마 활성 여부입니다.
 * @param isAndroid - Material Android theme active. Material Android 테마 활성 여부입니다.
 * @param isDark - Dark color scheme active. 다크 컬러 스킴 활성 여부입니다.
 */
function toggleThemeClasses(isWindows: boolean, isAndroid: boolean, isDark: boolean): void {
  const rootClasses = document.documentElement.classList;
  rootClasses.toggle("theme-windows-fluent", isWindows);
  rootClasses.toggle("theme-android-material", isAndroid);
  rootClasses.toggle("theme-windows-fluent-dark", isWindows && isDark);
  rootClasses.toggle("theme-windows-fluent-light", isWindows && !isDark);
  rootClasses.toggle("theme-android-material-dark", isAndroid && isDark);
  rootClasses.toggle("theme-android-material-light", isAndroid && !isDark);
}

/**
 * Applies the default font family CSS variable for the active platform theme.
 * 활성 플랫폼 테마에 대해 기본 글꼴 패밀리 CSS 변수를 적용합니다.
 *
 * @param root - Document root element. 문서 루트 요소입니다.
 * @param isWindows - Fluent Windows theme active. Fluent Windows 테마 활성 여부입니다.
 * @param isAndroid - Material Android theme active. Material Android 테마 활성 여부입니다.
 */
function applyDefaultFontFamily(
  root: HTMLElement,
  isWindows: boolean,
  isAndroid: boolean,
): void {
  if (isWindows) {
    root.style.setProperty("--risu-font-family", FLUENT_FONT_STACK);
  } else if (isAndroid) {
    root.style.setProperty(
      "--risu-font-family",
      'Roboto, "Noto Sans", system-ui, sans-serif',
    );
  } else {
    root.style.setProperty("--risu-font-family", "Arial, sans-serif");
  }
}

/**
 * Runs platform-specific side effects for the active theme.
 * 활성 테마에 대한 플랫폼별 부수 효과를 실행합니다.
 *
 * @param isWindows - Fluent Windows theme active. Fluent Windows 테마 활성 여부입니다.
 * @param isAndroid - Material Android theme active. Material Android 테마 활성 여부입니다.
 * @param isDark - Dark color scheme active. 다크 컬러 스킴 활성 여부입니다.
 */
function applyPlatformSideEffects(
  isWindows: boolean,
  isAndroid: boolean,
  isDark: boolean,
): void {
  if (isWindows && isTauriWindows) void ensureFluentWindowsBackdrop();
  if (isAndroid) void applyAndroidDynamicPalette(isDark);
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
  const targetTheme = resolveUITheme(theme ?? settings.uiTheme);
  const isWindows = targetTheme === "windows";
  const isAndroid = targetTheme === "android" && isCapacitorAndroid;
  const isDark = settings.colorScheme?.type !== "light";

  toggleThemeClasses(isWindows, isAndroid, isDark);

  const root = document.querySelector<HTMLElement>(":root");
  if (root && (!settings.font || settings.font === "default")) {
    applyDefaultFontFamily(root, isWindows, isAndroid);
  }

  applyPlatformSideEffects(isWindows, isAndroid, isDark);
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
