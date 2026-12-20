import {
  getLocale,
  isLocale,
  locales,
  setLocale,
  type Locale,
} from "src/paraglide/runtime";

export { getLocale, isLocale, locales, setLocale };
export type { Locale };
export type { HelpKey } from "./help";
export { getHelpMessage } from "./help";

const LEGACY_LOCALE_ALIASES: Record<string, Locale> = {
  cn: "zh-Hans",
};

/**
 * Resolves a stored or user-selected language code to a supported Paraglide locale.
 * 저장되었거나 사용자가 선택한 언어 코드를 지원하는 Paraglide 로케일로 변환합니다.
 *
 * @param lang - Raw language identifier (e.g. "ko", "cn", "zh-Hant"). / 원본 언어 식별자 (예: "ko", "cn", "zh-Hant").
 * @returns The matching supported Paraglide locale, defaulting to "en". / 일치하는 지원 Paraglide 로케일이며, 없으면 기본값 "en"을 반환합니다.
 */
export function resolveLocale(lang: string): Locale {
  const mapped = LEGACY_LOCALE_ALIASES[lang] ?? lang;
  return isLocale(mapped) ? mapped : "en";
}

/**
 * Switches the active application locale without reloading the document.
 * 문서를 새로고침하지 않고 활성 애플리케이션 로케일을 전환합니다.
 *
 * @param lang - Target language code to activate. / 활성화할 대상 언어 코드.
 * @returns Resolves once the locale has been updated. / 로케일이 업데이트되면 완료됩니다.
 */
export async function changeLanguage(lang: string): Promise<void> {
  const locale = resolveLocale(lang);
  await setLocale(locale, { reload: false });
}
