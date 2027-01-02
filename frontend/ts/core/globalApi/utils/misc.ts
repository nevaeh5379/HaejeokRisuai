import { appVer, appSubVer } from "../../appVersion";

const re = /\\/g;

/**
 * Gets the basename of a given path.
 * 주어진 경로의 파일명(basename)을 반환함.
 *
 * @param data - Path to extract the basename from. 파일명을 추출할 경로.
 * @returns Basename of the path. 경로의 파일명.
 */
export function getBasename(data: string) {
  const splited = data.replace(re, "/").split("/");
  const lasts = splited[splited.length - 1];
  return lasts;
}

/**
 * Removes non-Latin characters from a string, replaces multiple spaces with a single space, and trims the string.
 * 비라틴 문자를 제거하고 연속 공백을 하나로 줄여 앞뒤 공백을 제거함.
 *
 * @param data - Input string to process. 처리할 입력 문자열.
 * @returns Normalized ASCII string. 정규화된 ASCII 문자열.
 */
export function trimNonLatin(data: string) {
  return data
    .split("")
    .filter((c) => c.charCodeAt(0) < 0x80)
    .join("")
    .replace(/ +/g, " ")
    .trim();
}

/**
 * Looks up a language display name, returning undefined when the locale
 * cannot represent the given code.
 * 언어 표시 이름을 조회하고, 로케일이 주어진 코드를 표현할 수 없으면
 * undefined를 반환함.
 */
function lookupLanguageDisplayName(
  displayNames: Intl.DisplayNames,
  code: string,
): string | undefined {
  return displayNames.of(code);
}

export function getLanguageCodes(languageCode: string = "en") {
  const displayNames = new Intl.DisplayNames(
    [languageCode === "cn" ? "zh" : languageCode],
    {
      type: "language",
      fallback: "none",
    },
  );
  const languageCodes: {
    code: string;
    name: string;
  }[] = [];

  for (let i = 0x41; i <= 0x5a; i++) {
    for (let j = 0x41; j <= 0x5a; j++) {
      const code = String.fromCharCode(i) + String.fromCharCode(j);
      const name = lookupLanguageDisplayName(displayNames, code);
      if (!name) continue;
      languageCodes.push({
        code: code.toLocaleLowerCase(),
        name,
      });
    }
  }

  languageCodes.sort((a, b) => a.name.localeCompare(b.name));

  return languageCodes;
}

export function getVersionString(): string {
  let versionString = appVer;
  if (appSubVer) versionString += "-" + appSubVer;

  if (window.location.hostname === "nightly.risuai.xyz") {
    versionString += " (Nightly)";
  }

  if (window.location.hostname === "stable.risuai.xyz") {
    versionString += " (Stable)";
  }

  return versionString;
}
