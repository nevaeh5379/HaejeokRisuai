import { writable } from "svelte/store";
import { z } from "zod";

/** Display layout mode for the character picker in the new sidebar. 새 사이드바의 캐릭터 목록 표시 모드. */
export type NewSidebarCharViewMode = "list" | "grid";

const CHAR_VIEW_MODE_STORAGE_KEY = "risuai.newSidebar.charViewMode";
const FAVORITE_TOGGLES_STORAGE_KEY = "risuai.newSidebar.favoriteToggles";

const favoriteTogglesSchema = z
  .array(z.string().min(1))
  .transform((keys) => [...new Set(keys)]);

/**
 * Reactive open state for the right-side character configuration panel.
 * 우측 캐릭터 설정 패널의 열림 상태를 보관하는 반응형 스토어.
 */
export const rightCharacterPanelOpen = writable(false);

/**
 * Loads the persisted character list display mode from localStorage.
 * localStorage에서 저장된 캐릭터 목록 표시 모드를 불러옴.
 *
 * @returns Saved display mode, defaulting to "list". 저장된 표시 모드(기본값 "list").
 */
export function loadNewSidebarCharViewMode(): NewSidebarCharViewMode {
  if (typeof window === "undefined") {
    return "list";
  }
  try {
    const stored = window.localStorage.getItem(CHAR_VIEW_MODE_STORAGE_KEY);
    return stored === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

/**
 * Persists the character list display mode to localStorage.
 * 캐릭터 목록 표시 모드를 localStorage에 저장함.
 *
 * @param mode - Selected display mode. 선택한 표시 모드.
 */
export function saveNewSidebarCharViewMode(mode: NewSidebarCharViewMode): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(CHAR_VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or private-mode errors. 저장소 용량 초과 또는 시크릿 모드 오류를 무시함.
  }
}

/**
 * Loads the persisted favorite toggle keys from localStorage.
 * localStorage에서 즐겨찾기한 토글 키 목록을 불러옴.
 *
 * @returns Array of favorited toggle keys. 즐겨찾기된 토글 키 배열.
 */
export function loadFavoriteToggleKeys(): string[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(FAVORITE_TOGGLES_STORAGE_KEY);
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    const parsed = favoriteTogglesSchema.safeParse(value);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/**
 * Persists the favorite toggle keys to localStorage.
 * 즐겨찾기한 토글 키 목록을 localStorage에 저장함.
 *
 * @param keys - Toggle keys to persist. 저장할 토글 키 목록.
 */
function saveFavoriteToggleKeys(keys: readonly string[]): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      FAVORITE_TOGGLES_STORAGE_KEY,
      JSON.stringify(keys),
    );
  } catch {
    // Ignore storage quota or private-mode errors. 저장소 용량 초과 또는 시크릿 모드 오류를 무시함.
  }
}

/**
 * Reactive list of favorited prompt/module toggle keys for quick access.
 * 빠른 접근을 위해 즐겨찾기한 프롬프트/모듈 토글 키 목록 스토어.
 */
export const favoriteToggleKeys = writable<string[]>(loadFavoriteToggleKeys());

/**
 * Adds or removes a toggle key from the favorites list and persists the change.
 * 토글 키를 즐겨찾기 목록에 추가하거나 제거하고 저장함.
 *
 * @param key - Toggle key identifier. 토글 키 식별자.
 */
export function toggleFavoriteToggleKey(key: string): void {
  if (!key) return;
  favoriteToggleKeys.update((current) => {
    const next = current.includes(key)
      ? current.filter((item) => item !== key)
      : [...current, key];
    saveFavoriteToggleKeys(next);
    return next;
  });
}

/**
 * Toggles the right-side character configuration panel open or closed.
 * 우측 캐릭터 설정 패널의 열림 상태를 전환함.
 */
export function toggleRightCharacterPanel(): void {
  rightCharacterPanelOpen.update((open) => !open);
}
