import { writable } from "svelte/store";

/** Display layout mode for the character picker in the new sidebar. 새 사이드바의 캐릭터 목록 표시 모드. */
export type NewSidebarCharViewMode = "list" | "grid";

const CHAR_VIEW_MODE_STORAGE_KEY = "risuai.newSidebar.charViewMode";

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
    // Ignore storage quota or private-mode errors.
  }
}

/**
 * Toggles the right-side character configuration panel open or closed.
 * 우측 캐릭터 설정 패널의 열림 상태를 전환함.
 */
export function toggleRightCharacterPanel(): void {
  rightCharacterPanelOpen.update((open) => !open);
}
