import type { Plugin } from "vite";

const LOCALE_IMPORT_RE = /^import \* as (\w+) from "\.\/([^"]+)\.js";?\s*$/gm;

const MESSAGE_FN_RE =
  /const (\w+) = \/\*\*[\s\S]*?\*\/ \(\(inputs = \{\}, options = \{\}\) => \{\n\tconst locale = experimentalStaticLocale \?\? options\.locale \?\? getLocale\(\)\n(?:\tif \(locale === "[^"]+"\) return \w+\.\1\(inputs\)\n)+\treturn __en\.\1\(inputs\)\n\}\);/g;

/**
 * Builds the compact lazy locale loader and message factory preamble injected
 * into Paraglide's `_index.js`.
 * Paraglide `_index.js`에 주입할 경량 지연 로케일 로더 및 메시지 팩토리
 * 프리앰블을 생성함.
 *
 * @param locales - All locale module names to lazy-load. 지연 로딩할 모든 로케일 모듈 이름 목록.
 * @returns JavaScript preamble source. 자바스크립트 프리앰블 소스.
 */
function buildLazyLoaderPreamble(locales: readonly string[]): string {
  const entries = locales
    .map((locale) => `  ${JSON.stringify(locale)}: () => import("./${locale}.js"),`)
    .join("\n");

  return [
    "const __loadedLocales = new Map();",
    "let __fallbackLocaleMod = null;",
    "const __localeLoaders = {",
    entries,
    "};",
    "globalThis.__risuEnsureParaglideLocale = async (locale) => {",
    "  if (__loadedLocales.has(locale)) return;",
    "  const loader = __localeLoaders[locale];",
    "  if (!loader) return;",
    "  const mod = await loader();",
    "  __loadedLocales.set(locale, mod);",
    "  if (!__fallbackLocaleMod || locale === 'en') __fallbackLocaleMod = mod;",
    "};",
    "const __m = (k) => (inputs = {}, options = {}) => {",
    "  const locale = experimentalStaticLocale ?? options.locale ?? getLocale();",
    "  const mod = __loadedLocales.get(locale) ?? __fallbackLocaleMod;",
    "  const fn = mod?.[k] ?? __fallbackLocaleMod?.[k];",
    '  return fn ? fn(inputs) : "";',
    "};",
  ].join("\n");
}

/**
 * Rewrites Paraglide's generated `messages/_index.js` so all locale modules
 * are loaded on demand via dynamic `import()` and message wrappers share a
 * single compact factory function instead of 3,500+ duplicated closures.
 *
 * Paraglide가 생성한 `messages/_index.js`를 변환하여 모든 로케일 모듈이
 * 필요 시 동적 `import()`로 로드되고 3,500개 이상의 중복 클로저 대신
 * 단일 경량 팩토리 함수를 공유하도록 함.
 *
 * @returns Vite plugin instance. Vite 플러그인 인스턴스.
 */
export function paraglideLazyLocalesPlugin(): Plugin {
  return {
    name: "risu-paraglide-lazy-locales",
    enforce: "pre",
    transform(code, id) {
      const normalized = id.replace(/\\/g, "/");
      if (!normalized.endsWith("/frontend/paraglide/messages/_index.js")) {
        return null;
      }

      const locales: string[] = [];
      let stripped = code.replace(
        LOCALE_IMPORT_RE,
        (_fullMatch, _ident: string, locale: string) => {
          locales.push(locale);
          return "";
        },
      );

      if (locales.length === 0) return null;

      const preamble = buildLazyLoaderPreamble(locales);
      stripped = stripped.replace(
        'import { getLocale, experimentalStaticLocale } from "../runtime.js"',
        `import { getLocale, experimentalStaticLocale } from "../runtime.js"\n${preamble}`,
      );

      const rewritten = stripped.replace(
        MESSAGE_FN_RE,
        (_match, fnName: string) => `const ${fnName} = __m(${JSON.stringify(fnName)});`,
      );

      return { code: rewritten, map: null };
    },
  };
}
