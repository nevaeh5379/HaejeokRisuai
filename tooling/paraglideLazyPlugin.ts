import type { Plugin } from "vite";

const NON_EN_IMPORT_RE =
  /^import \* as (\w+) from "\.\/([^"]+)\.js";?\s*$/gm;

const DISPATCH_BLOCK_RE =
  /const locale = experimentalStaticLocale \?\? options\.locale \?\? getLocale\(\)\n(?:\tif \(locale === "[^"]+"\) return \w+\.(\w+)\(inputs\)\n)+\treturn __en\.\1\(inputs\)/g;

/**
 * Builds the lazy locale loader preamble injected into Paraglide's `_index.js`.
 * Paraglide `_index.js`에 주입할 지연 로케일 로더 프리앰블을 생성함.
 *
 * @param locales - Non-English locale module names to lazy-load. 지연 로딩할 비영어 로케일 모듈 이름 목록.
 * @returns JavaScript preamble source. 자바스크립트 프리앰블 소스.
 */
function buildLazyLoaderPreamble(locales: readonly string[]): string {
  const entries = locales
    .map((locale) => `  ${JSON.stringify(locale)}: () => import("./${locale}.js"),`)
    .join("\n");

  return [
    "const __loadedLocales = new Map();",
    "const __localeLoaders = {",
    entries,
    "};",
    "globalThis.__risuEnsureParaglideLocale = async (locale) => {",
    '  if (locale === "en" || __loadedLocales.has(locale)) return;',
    "  const loader = __localeLoaders[locale];",
    "  if (!loader) return;",
    "  __loadedLocales.set(locale, await loader());",
    "};",
  ].join("\n");
}

/**
 * Rewrites Paraglide's generated `messages/_index.js` so non-English locale
 * modules are loaded on demand via dynamic `import()` instead of being bundled
 * eagerly into the initial startup chunk.
 *
 * Paraglide가 생성한 `messages/_index.js`를 변환하여 비영어 로케일 모듈이
 * 초기 구동 청크에 정적으로 포함되지 않고 필요 시 동적 `import()`로 로드되도록 함.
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

      const nonEnLocales: string[] = [];
      let stripped = code.replace(
        NON_EN_IMPORT_RE,
        (fullMatch, _ident: string, locale: string) => {
          if (locale === "en") return fullMatch;
          nonEnLocales.push(locale);
          return "";
        },
      );

      if (nonEnLocales.length === 0) return null;

      const preamble = buildLazyLoaderPreamble(nonEnLocales);
      stripped = stripped.replace(
        'import * as __en from "./en.js"',
        `import * as __en from "./en.js"\n${preamble}`,
      );

      const rewritten = stripped.replace(
        DISPATCH_BLOCK_RE,
        (_match, fnName: string) =>
          [
            "const locale = experimentalStaticLocale ?? options.locale ?? getLocale()",
            `\tconst __mod = locale === "en" ? __en : (__loadedLocales.get(locale) ?? __en)`,
            `\treturn (__mod.${fnName} ?? __en.${fnName})(inputs)`,
          ].join("\n"),
      );

      return { code: rewritten, map: null };
    },
  };
}
