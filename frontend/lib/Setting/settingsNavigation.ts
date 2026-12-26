import * as m from "src/paraglide/messages";
import type { MobileBotTarget } from "src/ts/core/stores.svelte";

/** Model tab selected inside the bot settings page. 챗봇 설정 페이지에서 선택된 모델 탭. */
export type BotModelTab = "main" | "sub" | "provider";

/**
 * Navigation target produced by settings search.
 * 설정 검색이 만든 이동 대상.
 */
export interface SettingsSearchNavigation {
  menuIndex: number;
  subTab?: number;
  modelTab?: BotModelTab;
}

/**
 * Bot submenu selected on desktop.
 * 데스크톱에서 선택된 챗봇 서브 메뉴.
 */
export interface DesktopBotTarget {
  submenu: number;
  modelTab?: BotModelTab;
}

/**
 * Titles for the settings menus, keyed by menu index.
 * 메뉴 인덱스를 키로 하는 설정 메뉴 제목.
 */
const menuTitles: Record<number, () => string> = {
  0: () => `${m.data()} & ${m.backup()}`,
  1: () => m.modelSettings(),
  2: () => m.mediaSettings(),
  3: () => m.display(),
  4: () => m.plugin(),
  6: () => m.advancedSettings(),
  7: () => m.community(),
  8: () => m.globalLoreBook(),
  9: () => m.globalRegexScript(),
  10: () => m.language(),
  11: () => m.accessibility(),
  12: () => m.persona(),
  13: () => m.promptTemplate(),
  14: () => m.modules(),
  15: () => m.hotkey(),
  17: () => "저장소",
  18: () => m.prompt(),
  19: () => m.longTermMemory(),
  20: () => m.mcp(),
  77: () => m.supporterThanks(),
};

/**
 * Resolves the title shown for the active settings menu.
 * 활성화된 설정 메뉴에 표시할 제목을 결정함.
 *
 * @param menuIndex - Active settings menu index. 활성화된 설정 메뉴 인덱스.
 * @param isMobile - Whether the mobile layout is active. 모바일 레이아웃 활성화 여부.
 * @param mobileBotTitle - Title from the mobile bot target, if any. 모바일 챗봇 대상 제목(있는 경우).
 * @returns Title to display, or the generic settings title for unknown menus. 표시할 제목, 알 수 없는 메뉴 시 일반 설정 제목.
 */
export function resolveMenuTitle(
  menuIndex: number,
  isMobile: boolean,
  mobileBotTitle: string | undefined,
): string {
  if (isMobile && (menuIndex === 1 || menuIndex === 2 || menuIndex === 18) && mobileBotTitle) {
    return mobileBotTitle;
  }
  if (menuIndex in menuTitles) {
    return menuTitles[menuIndex]();
  }
  return m.settings();
}

/**
 * Resolves the bot submenu for the bot settings page.
 * 챗봇 설정 페이지의 서브 메뉴를 결정함.
 *
 * Search navigation wins when it targets the bot menu, even when it carries
 * no sub-tab; otherwise the mobile target wins on mobile, and the desktop
 * target wins elsewhere.
 * 검색 이동이 챗봇 메뉴를 대상으로 하면 서브 탭이 없어도 우선하고, 그 외에는 모바일에서는 모바일 대상, 그 외 환경에서는 데스크톱 대상이 우선함.
 *
 * @param searchNavigation - Active search navigation, if any. 활성화된 검색 이동(있는 경우).
 * @param isMobile - Whether the mobile layout is active. 모바일 레이아웃 활성화 여부.
 * @param mobileBotTarget - Mobile bot target, if any. 모바일 챗봇 대상(있는 경우).
 * @param desktopSubmenu - Desktop submenu to fall back to. 폴백으로 사용할 데스크톱 서브 메뉴.
 * @returns Submenu index, or undefined when search navigation targets the bot menu without a sub-tab. 서브 메뉴 인덱스, 서브 탭 없는 챗봇 메뉴 검색 이동 시 undefined.
 */
export function resolveBotSubmenu(
  searchNavigation: SettingsSearchNavigation | null,
  isMobile: boolean,
  mobileBotTarget: MobileBotTarget | null,
  desktopSubmenu: number,
): number | undefined {
  if (searchNavigation !== null && searchNavigation.menuIndex === 1) {
    return searchNavigation.subTab;
  }
  if (isMobile && mobileBotTarget !== null) {
    return mobileBotTarget.submenu;
  }
  return desktopSubmenu;
}

/**
 * Resolves the model tab for the bot settings page.
 * 챗봇 설정 페이지의 모델 탭을 결정함.
 *
 * Search navigation wins when it targets the bot menu with a model tab,
 * otherwise the mobile target wins on mobile, and the desktop target wins
 * elsewhere.
 * 검색 이동이 모델 탭을 포함해 챗봇 메뉴를 대상으로 하면 우선하고, 그 외에는 모바일에서는 모바일 대상, 그 외 환경에서는 데스크톱 대상이 우선함.
 *
 * @param searchNavigation - Active search navigation, if any. 활성화된 검색 이동(있는 경우).
 * @param isMobile - Whether the mobile layout is active. 모바일 레이아웃 활성화 여부.
 * @param mobileBotTarget - Mobile bot target, if any. 모바일 챗봇 대상(있는 경우).
 * @param desktopModelTab - Desktop model tab to fall back to. 폴백으로 사용할 데스크톱 모델 탭.
 * @returns Model tab to show, or undefined when no target specifies one. 표시할 모델 탭, 지정 대상이 없을 시 undefined.
 */
export function resolveBotModelTab(
  searchNavigation: SettingsSearchNavigation | null,
  isMobile: boolean,
  mobileBotTarget: MobileBotTarget | null,
  desktopModelTab: BotModelTab | undefined,
): BotModelTab | undefined {
  if (
    searchNavigation !== null &&
    searchNavigation.menuIndex === 1 &&
    searchNavigation.modelTab !== undefined
  ) {
    return searchNavigation.modelTab;
  }
  if (isMobile && mobileBotTarget?.modelTab !== undefined) {
    return mobileBotTarget.modelTab;
  }
  return desktopModelTab;
}

/**
 * Resolves the submenu for the prompt category settings page.
 * 프롬프트 카테고리 설정 페이지의 서브 메뉴를 결정함.
 *
 * Search navigation wins when it targets the prompt category menu, even when it carries
 * no sub-tab; otherwise the mobile target wins on mobile, and the desktop
 * submenu wins elsewhere.
 * 검색 이동이 프롬프트 카테고리 메뉴를 대상으로 하면 서브 탭이 없어도 우선하고, 그 외에는 모바일에서는 모바일 대상, 그 외 환경에서는 데스크톱 서브 메뉴가 우선함.
 *
 * @param searchNavigation - Active search navigation, if any. 활성화된 검색 이동(있는 경우).
 * @param isMobile - Whether the mobile layout is active. 모바일 레이아웃 활성화 여부.
 * @param mobileBotTarget - Mobile target, if any. 모바일 대상(있는 경우).
 * @param desktopSubmenu - Desktop submenu to fall back to. 폴백으로 사용할 데스크톱 서브 메뉴.
 * @returns Submenu index, or undefined when search navigation targets the prompt menu without a sub-tab. 서브 메뉴 인덱스, 서브 탭 없는 프롬프트 메뉴 검색 이동 시 undefined.
 */
export function resolvePromptSubmenu(
  searchNavigation: SettingsSearchNavigation | null,
  isMobile: boolean,
  mobileBotTarget: MobileBotTarget | null,
  desktopSubmenu: number,
): number | undefined {
  if (searchNavigation !== null && searchNavigation.menuIndex === 18) {
    return searchNavigation.subTab;
  }
  if (isMobile && mobileBotTarget !== null) {
    return mobileBotTarget.submenu;
  }
  return desktopSubmenu;
}

/**
 * Resolves the submenu for the media settings page.
 * 미디어 설정 페이지의 서브 메뉴를 결정함.
 *
 * Search navigation wins when it targets the media menu, even when it carries
 * no sub-tab; otherwise the mobile target wins on mobile, and the desktop
 * submenu wins elsewhere.
 * 검색 이동이 미디어 메뉴를 대상으로 하면 서브 탭이 없어도 우선하고, 그 외에는 모바일에서는 모바일 대상, 그 외 환경에서는 데스크톱 서브 메뉴가 우선함.
 *
 * @param searchNavigation - Active search navigation, if any. 활성화된 검색 이동(있는 경우).
 * @param isMobile - Whether the mobile layout is active. 모바일 레이아웃 활성화 여부.
 * @param mobileBotTarget - Mobile target, if any. 모바일 대상(있는 경우).
 * @param desktopSubmenu - Desktop submenu to fall back to. 폴백으로 사용할 데스크톱 서브 메뉴.
 * @returns Submenu index, or undefined when search navigation targets the media menu without a sub-tab. 서브 메뉴 인덱스, 서브 탭 없는 미디어 메뉴 검색 이동 시 undefined.
 */
export function resolveMediaSubmenu(
  searchNavigation: SettingsSearchNavigation | null,
  isMobile: boolean,
  mobileBotTarget: MobileBotTarget | null,
  desktopSubmenu: number,
): number | undefined {
  if (searchNavigation !== null && searchNavigation.menuIndex === 2) {
    return searchNavigation.subTab;
  }
  if (isMobile && mobileBotTarget !== null) {
    return mobileBotTarget.submenu;
  }
  return desktopSubmenu;
}
