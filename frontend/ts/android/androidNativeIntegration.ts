import { Capacitor, registerPlugin } from "@capacitor/core";

export type AndroidNativeEntry = {
  type:
    "share-text" | "process-text" | "open-chat" | "open-character" | "new-chat";
  text?: string;
  subject?: string;
  mimeType?: string;
  characterId?: string;
  chatId?: string;
};

export interface AndroidShortcutItem {
  characterId: string;
  chatId: string;
  label: string;
}

export interface AndroidRecentChatWidgetItem {
  characterId: string;
  chatId: string;
  characterName: string;
  chatName: string;
  lastMessage: string;
  iconData?: string | null;
}

interface NativeIntegrationPlugin {
  consumePendingEntries(): Promise<{ entries: AndroidNativeEntry[] }>;
  updateShortcuts(options: {
    items: AndroidShortcutItem[];
  }): Promise<{ updated: number }>;
  updateRecentChatWidget(options: {
    items: AndroidRecentChatWidgetItem[];
  }): Promise<void>;
  setSystemBarAppearance(options: { dark: boolean }): Promise<void>;
  setNavigationBarHidden(options: { hidden: boolean }): Promise<void>;
  getSystemPalette(): Promise<{
    available: boolean;
    accentLight?: string;
    accentDark?: string;
    accentContainerLight?: string;
    accentContainerDark?: string;
    surfaceLight?: string;
    surfaceDark?: string;
    surfaceHighLight?: string;
    surfaceHighDark?: string;
    onSurfaceLight?: string;
    onSurfaceDark?: string;
    onSurfaceVariantLight?: string;
    onSurfaceVariantDark?: string;
    outlineLight?: string;
    outlineDark?: string;
  }>;
  haptic(options: {
    type: "selection" | "confirm" | "reject" | "longPress";
  }): Promise<{ performed: boolean }>;
  requestPinRecentChatWidget(): Promise<{
    supported: boolean;
    accepted: boolean;
  }>;
  requestPinWidget(options: {
    type: "recent" | "compact" | "grid" | "strip";
  }): Promise<{
    supported: boolean;
    accepted: boolean;
  }>;
  requestQuickSettingsTile(): Promise<{
    supported: boolean;
    result: number;
  }>;
}

const isAndroidNative =
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
const nativeIntegration = isAndroidNative
  ? registerPlugin<NativeIntegrationPlugin>("NativeIntegration")
  : null;

export function usesAndroidNativeIntegration(): boolean {
  return nativeIntegration !== null;
}

export async function updateAndroidShortcuts(
  items: AndroidShortcutItem[],
): Promise<number> {
  if (!nativeIntegration) return 0;
  try {
    return (await nativeIntegration.updateShortcuts({ items })).updated;
  } catch (error) {
    console.warn(
      "[NativeIntegration] Failed to update Android shortcuts:",
      error,
    );
    return 0;
  }
}

export async function updateAndroidRecentChatWidget(
  items: AndroidRecentChatWidgetItem[],
): Promise<void> {
  if (!nativeIntegration) return;
  try {
    await nativeIntegration.updateRecentChatWidget({ items });
  } catch (error) {
    console.warn(
      "[NativeIntegration] Failed to update Android widgets:",
      error,
    );
  }
}

export async function syncAndroidSystemBars(dark: boolean): Promise<void> {
  if (!nativeIntegration) return;
  try {
    await nativeIntegration.setSystemBarAppearance({ dark });
  } catch (error) {
    console.warn(
      "[NativeIntegration] Failed to sync Android system bars:",
      error,
    );
  }
}

export async function setAndroidNavigationBarHidden(
  hidden: boolean,
): Promise<void> {
  if (!nativeIntegration) return;
  try {
    await nativeIntegration.setNavigationBarHidden({ hidden });
  } catch (error) {
    console.warn(
      "[NativeIntegration] Failed to update Android navigation bar visibility:",
      error,
    );
  }
}

export async function applyAndroidDynamicPalette(dark: boolean): Promise<void> {
  if (!nativeIntegration || typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root.classList.contains("theme-android-material")) return;
  try {
    const palette = await nativeIntegration.getSystemPalette();
    if (
      !root.classList.contains("theme-android-material") ||
      !palette.available
    ) {
      return;
    }
    applyAndroidPaletteVariables(root, dark, palette);
  } catch (error) {
    console.warn(
      "[NativeIntegration] Failed to read Android dynamic colors:",
      error,
    );
  }
}

type SystemPalette = Awaited<
  ReturnType<NativeIntegrationPlugin["getSystemPalette"]>
>;

/**
 * Writes the wallpaper-derived palette into Risu's CSS custom properties.
 * 월페이퍼에서 파생된 팔레트를 Risu의 CSS 사용자 정의 속성에 기록합니다.
 */
/** Picks the light or dark variant of a palette token. */
function paletteVariant(
  dark: boolean,
  lightValue: string | undefined,
  darkValue: string | undefined,
): string | undefined {
  return dark ? darkValue : lightValue;
}

function applyAndroidPaletteVariables(
  root: HTMLElement,
  dark: boolean,
  palette: SystemPalette,
): void {
  const accent = paletteVariant(dark, palette.accentLight, palette.accentDark);
  const accentContainer = paletteVariant(
    dark,
    palette.accentContainerLight,
    palette.accentContainerDark,
  );
  const surface = paletteVariant(dark, palette.surfaceLight, palette.surfaceDark);
  const surfaceHigh = paletteVariant(
    dark,
    palette.surfaceHighLight,
    palette.surfaceHighDark,
  );
  const onSurface = paletteVariant(
    dark,
    palette.onSurfaceLight,
    palette.onSurfaceDark,
  );
  const onSurfaceVariant = paletteVariant(
    dark,
    palette.onSurfaceVariantLight,
    palette.onSurfaceVariantDark,
  );
  const outline = paletteVariant(dark, palette.outlineLight, palette.outlineDark);

  const set = (name: string, value?: string) => {
    if (value) root.style.setProperty(name, value);
  };
  set("--risu-android-system-accent", accent);
  set("--risu-android-system-accent-container", accentContainer);
  set("--risu-android-system-surface", surface);
  set("--risu-android-system-surface-high", surfaceHigh);
  set("--risu-android-system-on-surface", onSurface);
  set("--risu-android-system-on-surface-variant", onSurfaceVariant);
  set("--risu-android-system-outline", outline);

  // Feed the native palette into Risu's existing tokens so every surface,
  // not just one button, visibly follows Android's wallpaper-derived colors.
  set("--risu-theme-bgcolor", surface);
  set("--risu-theme-darkbg", surfaceHigh ?? surface);
  set("--risu-theme-borderc", accent);
  set("--risu-theme-selected", accentContainer ?? surfaceHigh);
  set("--risu-theme-textcolor", onSurface);
  set("--risu-theme-textcolor2", onSurfaceVariant);
  set("--risu-theme-darkborderc", outline);
  set("--risu-theme-darkbutton", accentContainer ?? surfaceHigh);
}

export async function triggerAndroidHaptic(
  type: "selection" | "confirm" | "reject" | "longPress",
): Promise<boolean> {
  if (!nativeIntegration) return false;
  try {
    return (await nativeIntegration.haptic({ type })).performed;
  } catch (error) {
    console.warn(
      "[NativeIntegration] Failed to perform haptic feedback:",
      error,
    );
    return false;
  }
}

export type AndroidWidgetType = "recent" | "compact" | "grid" | "strip";

export async function requestAndroidWidget(type: AndroidWidgetType): Promise<{
  supported: boolean;
  accepted: boolean;
}> {
  if (!nativeIntegration) return { supported: false, accepted: false };
  return nativeIntegration.requestPinWidget({ type });
}

export async function requestAndroidRecentChatWidget(): Promise<{
  supported: boolean;
  accepted: boolean;
}> {
  return requestAndroidWidget("recent");
}

export async function requestAndroidQuickSettingsTile(): Promise<{
  supported: boolean;
  result: number;
}> {
  if (!nativeIntegration) return { supported: false, result: -1 };
  return nativeIntegration.requestQuickSettingsTile();
}

/** Routes one batch of pending entries until disposed. */
async function handleEntryBatch(
  entries: AndroidNativeEntry[],
  handler: (entry: AndroidNativeEntry) => void | Promise<void>,
  isDisposed: () => boolean,
): Promise<void> {
  for (const entry of entries) {
    if (isDisposed()) break;
    await handler(entry);
  }
}

/** Consumes pending native entries until disposed or the queue drains. */
async function drainEntries(
  consume: () => Promise<{ entries: AndroidNativeEntry[] }>,
  handler: (entry: AndroidNativeEntry) => void | Promise<void>,
  isDisposed: () => boolean,
): Promise<void> {
  try {
    do {
      const result = await consume();
      if (isDisposed() || result.entries.length === 0) break;
      await handleEntryBatch(result.entries, handler, isDisposed);
    } while (!isDisposed());
  } catch (error) {
    console.warn(
      "[NativeIntegration] Failed to consume Android entry:",
      error,
    );
  }
}

interface DisposalFlag {
  isDisposed(): boolean;
  dispose(): void;
}

/**
 * Closure-isolated disposal flag (explicit return types keep CFA out).
 * 클로저로 격리된 폐기 플래그(명시적 반환 타입으로 흐름 분석 차단).
 */
function createDisposalFlag(): DisposalFlag {
  let disposed = false;
  return {
    isDisposed: (): boolean => disposed,
    dispose: (): void => {
      disposed = true;
    },
  };
}

export function installAndroidNativeEntryHandler(
  handler: (entry: AndroidNativeEntry) => void | Promise<void>,
): () => void {
  if (!nativeIntegration || typeof window === "undefined") return () => {};

  const disposed = createDisposalFlag();
  let draining: Promise<void> | null = null;

  const drain = () => {
    if (draining) return draining;
    draining = drainEntries(
      () => nativeIntegration.consumePendingEntries(),
      handler,
      disposed.isDisposed,
    ).finally(() => {
      draining = null;
    });
    return draining;
  };

  const onAvailable = () => void drain();
  window.addEventListener("risu:native-entry-available", onAvailable);
  void drain();

  return () => {
    disposed.dispose();
    window.removeEventListener("risu:native-entry-available", onAvailable);
  };
}
