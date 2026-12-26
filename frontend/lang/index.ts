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
 * 저장되었거나 사용자가 선택한 언어 코드를 지원하는 Paraglide 로케일로 변환함.
 *
 * @param lang - Raw language identifier (e.g. "ko", "cn", "zh-Hant"). / 원본 언어 식별자 (예: "ko", "cn", "zh-Hant").
 * @returns The matching supported Paraglide locale, defaulting to "en". 일치하는 지원 Paraglide 로케일, 없으면 기본값 "en".
 */
export function resolveLocale(lang: string): Locale {
  const mapped = LEGACY_LOCALE_ALIASES[lang] ?? lang;
  return isLocale(mapped) ? mapped : "en";
}

declare global {
  var __risuEnsureParaglideLocale:
    | ((locale: string) => Promise<void>)
    | undefined;
}

/**
 * Preloads the initial locale module (based on the active Paraglide locale or
 * browser language) before the first UI components mount.
 * 첫 UI 컴포넌트가 마운트되기 전에 활성 Paraglide 로케일 또는 브라우저 언어에
 * 맞는 초기 로케일 모듈을 미리 로드함.
 *
 * @param preferredLang - Optional preferred language hint. 선택적 우선 언어 힌트.
 */
export async function ensureInitialLocale(
  preferredLang?: string,
): Promise<void> {
  const hint =
    preferredLang ??
    (typeof navigator !== "undefined"
      ? navigator.language.split("-")[0]
      : undefined);
  const locale = hint ? resolveLocale(hint) : getLocale();
  await globalThis.__risuEnsureParaglideLocale?.(locale);
  if (locale !== getLocale()) {
    await setLocale(locale, { reload: false });
  }
}

/**
 * Switches the active application locale without reloading the document.
 * 문서를 새로고침하지 않고 활성 애플리케이션 로케일을 전환함.
 *
 * @param lang - Target language code to activate. / 활성화할 대상 언어 코드.
 * @returns Resolves once the locale has been updated. 로케일 업데이트 완료 시 이행되는 프로미스.
 */
export async function changeLanguage(lang: string): Promise<void> {
  const locale = resolveLocale(lang);
  await globalThis.__risuEnsureParaglideLocale?.(locale);
  await setLocale(locale, { reload: false });
}
