import { z } from "zod";
import { isTauriWindows } from "../core/platform";

/**
 * Valid Windows native backdrop material effects.
 * 유효한 Windows 네이티브 백드롭 재질 효과 스키마.
 */
export const windowsBackdropEffectSchema = z.enum(["acrylic", "mica", "tabbed"]);

/**
 * Windows native backdrop material effect type.
 * Windows 네이티브 백드롭 재질 효과 타입.
 */
export type WindowsBackdropEffect = z.infer<typeof windowsBackdropEffectSchema>;

export interface WindowsTransparencyPreferences {
  enabled: boolean;
  effect: WindowsBackdropEffect;
  opacity: number;
}

const STORAGE_KEY = "risu.windowsTransparency.v1";
const CHANGE_EVENT = "risu://windows-transparency-changed";
const DEFAULT_PREFERENCES: WindowsTransparencyPreferences = {
  enabled: true,
  effect: "acrylic",
  opacity: 95,
};

let eventListenerReady = false;

const storedPreferencesSchema = z.strictObject({
  enabled: z.boolean().optional(),
  effect: windowsBackdropEffectSchema.optional(),
  opacity: z.union([z.number(), z.string()]).optional(),
});

/**
 * Clamps an optional numeric or string opacity value to an integer in 0..100,
 * defaulting when non-finite.
 * 선택적 숫자 또는 문자열 불투명도 값을 0..100 정수로 제한하며, 유한하지
 * 않으면 기본값을 반환함.
 */
function normalizeOpacity(opacity: number | string | undefined): number {
  const numeric = Number(opacity);
  return Number.isFinite(numeric)
    ? Math.min(100, Math.max(0, Math.round(numeric)))
    : DEFAULT_PREFERENCES.opacity;
}

/**
 * Validates and normalizes Windows transparency preferences into concrete
 * defaults for absent fields.
 * Windows 투명도 설정을 검증하고 누락된 필드는 기본값으로 정규화함.
 */
function normalizePreferences(
  value: z.input<typeof storedPreferencesSchema> | null,
): WindowsTransparencyPreferences {
  const parsed = storedPreferencesSchema.safeParse(value);
  if (!parsed.success) return { ...DEFAULT_PREFERENCES };
  return {
    enabled: parsed.data.enabled ?? DEFAULT_PREFERENCES.enabled,
    effect: parsed.data.effect ?? DEFAULT_PREFERENCES.effect,
    opacity: normalizeOpacity(parsed.data.opacity),
  };
}

export function getWindowsTransparencyPreferences(): WindowsTransparencyPreferences {
  if (!isTauriWindows || typeof localStorage === "undefined") {
    return { ...DEFAULT_PREFERENCES };
  }

  try {
    const parsed = storedPreferencesSchema.safeParse(
      JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"),
    );
    return parsed.success
      ? normalizePreferences(parsed.data)
      : { ...DEFAULT_PREFERENCES };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function applyWindowsTransparencyToDocument(
  preferences = getWindowsTransparencyPreferences(),
): void {
  if (!isTauriWindows || typeof document === "undefined") return;

  document.documentElement.classList.toggle(
    "tauri-windows-vibrancy",
    preferences.enabled,
  );
  document.documentElement.style.setProperty(
    "--risu-windows-material-opacity",
    `${preferences.opacity}%`,
  );
}

async function syncNativeBackdrop(
  preferences: WindowsTransparencyPreferences,
): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("set_risu_windows_backdrop", {
    effect: preferences.enabled ? preferences.effect : "off",
  });
}

export async function initializeWindowsTransparency(): Promise<void> {
  if (!isTauriWindows) return;

  const preferences = getWindowsTransparencyPreferences();
  applyWindowsTransparencyToDocument(preferences);

  if (!eventListenerReady) {
    eventListenerReady = true;
    const { listen } = await import("@tauri-apps/api/event");
    await listen<WindowsTransparencyPreferences>(CHANGE_EVENT, (event) => {
      applyWindowsTransparencyToDocument(normalizePreferences(event.payload));
    });
  }

  try {
    await syncNativeBackdrop(preferences);
  } catch (error) {
    console.warn("Failed to apply the Windows backdrop preference:", error);
  }
}

export async function setWindowsTransparencyPreferences(
  value: WindowsTransparencyPreferences,
): Promise<WindowsTransparencyPreferences> {
  const preferences = normalizePreferences(value);
  if (!isTauriWindows) return preferences;

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch (error) {
    console.warn("Failed to save the Windows transparency preference:", error);
  }

  applyWindowsTransparencyToDocument(preferences);

  try {
    const [{ emit }] = await Promise.all([
      import("@tauri-apps/api/event"),
      syncNativeBackdrop(preferences),
    ]);
    await emit(CHANGE_EVENT, preferences);
  } catch (error) {
    console.warn("Failed to apply the Windows transparency preference:", error);
  }

  return preferences;
}

export async function ensureFluentWindowsBackdrop(): Promise<void> {
  if (!isTauriWindows) return;
  const preferences = getWindowsTransparencyPreferences();
  try {
    await syncNativeBackdrop(preferences);
  } catch (error) {
    console.warn("Failed to apply the Windows transparency preference:", error);
  }
}
