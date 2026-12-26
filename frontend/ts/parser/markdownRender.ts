import DOMPurify from "dompurify";
import markdownit from "markdown-it";
import type KatexType from "katex";
import type HljsCoreType from "highlight.js/lib/core";
import { LRUCache } from "lru-cache";
import css, {
  type CssAtRuleAST,
  type CssDeclarationAST,
  type CssRuleAST,
} from "@adobe/css-tools";
import cssSelectorParser from "postcss-selector-parser";
import * as m from "src/paraglide/messages";

let loadedKatex: typeof KatexType | null = null;
let loadedHljs: typeof HljsCoreType | null = null;

/**
 * Lazily loads KaTeX and its stylesheet on first math expression encounter.
 * 첫 수식 표현을 만났을 때 KaTeX와 스타일시트를 지연 로딩함.
 */
async function ensureKatexLoaded(): Promise<void> {
  if (loadedKatex) return;
  const [katexMod] = await Promise.all([
    import("katex"),
    import("katex/dist/katex.min.css"),
  ]);
  loadedKatex = katexMod.default;
}

/**
 * Lazily loads highlight.js core and its theme stylesheet on first code block.
 * 첫 코드 블록을 만났을 때 highlight.js 코어와 테마 스타일시트를 지연 로딩함.
 */
async function ensureHljsLoaded(): Promise<typeof HljsCoreType> {
  if (loadedHljs) return loadedHljs;
  const [hljsMod] = await Promise.all([
    import("highlight.js/lib/core"),
    import("highlight.js/styles/atom-one-dark.min.css"),
  ]);
  loadedHljs = hljsMod.default;
  return loadedHljs;
}
import { get } from "svelte/store";
import { isTauri } from "src/ts/core/platform";
import { aiWatermarkingLawApplies } from "../core/globalApi.svelte";
import {
  adaptCssValue,
  adaptFullCssText,
  adaptInlineStyle,
  adaptSingleColor,
  type ColorAdaptEngine,
  type ColorRole,
} from "../gui/colorAdapt";
import { ColorSchemeTypeStore } from "../gui/colorscheme";
import { shouldForceKeepMediaSrc } from "../media/mediaSrc";
import type { ParserSettingsView } from "./parserState.svelte";
import {
  hljsRenderCache,
  hoistChatCssImport,
  katexRenderCache,
  scopedClassCache,
} from "./markdownRenderCaches";
import {
  currentParserSettings,
  withParserSettings,
} from "./parserState.svelte";
import { risuEscape } from "@risuai/cbs";
import { risuChatParser } from "./risuChatParser";

const markdownItOptions = {
  html: true,
  breaks: true,
  linkify: false,
  typographer: true,
  quotes: "\u{E9b0}\u{E9b1}\u{E9b2}\u{E9b3}", //placeholder characters to convert to real quotes
};

type MarkdownItInstance = ReturnType<typeof markdownit>;

const md = markdownit(markdownItOptions); // NOSONAR — raw HTML is intentionally parsed and always sanitized downstream with DOMPurify
const mdHighlight = markdownit({ // NOSONAR — raw HTML is intentionally parsed and always sanitized downstream with DOMPurify
  highlight: function (str, lang) {
    if (lang) {
      return (
        `<pre-hljs-placeholder lang="${lang}">` +
        str +
        "</pre-hljs-placeholder>"
      );
    }

    return "";
  },
  ...markdownItOptions,
});

md.disable(["code"]);
mdHighlight.disable(["code"]);

type SanitizedAttributeInfo = {
  attrName: string;
  attrValue: string;
  forceKeepAttr?: boolean;
};

/**
 * Removes iframe nodes unless they point at the YouTube embed host.
 * YouTube 임베드 호스트가 아닌 iframe 노드를 제거함.
 *
 * @param node - Iframe element. iframe 요소.
 * @returns `true` when the node was removed. 노드가 제거되면 `true`.
 */
function removeNonEmbedIframe(node: Element): boolean {
  const src = node.getAttribute("src") || "";
  if (src.startsWith("https://www.youtube.com/embed/")) return false;
  node.parentNode?.removeChild(node);
  return true;
}

/**
 * Applies the image hiding/loading policy to a sanitized img node.
 * 새니티즈된 img 노드에 이미지 숨김/로딩 정책을 적용함.
 *
 * @param node - Img element. img 요소.
 */
function handleSanitizedImage(node: Element): void {
  // Hide external images when hideAllImages is enabled
  if (currentParserSettings().hideAllImages) {
    const src = node.getAttribute("src") || "";
    // Replace with placeholder if it's an external/loaded image
    if (
      src &&
      !src.startsWith("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP")
    ) {
      node.setAttribute("src", "/none.webp");
      node.setAttribute("alt", "?");
    }
    return;
  }

  const loading = node.getAttribute("loading");
  if (!loading) node.setAttribute("loading", "lazy");

  const decoding = node.getAttribute("decoding");
  if (!decoding) node.setAttribute("decoding", "async");
}

DOMPurify.addHook("uponSanitizeElement", (node, data) => {
  if (!(node instanceof Element)) return;
  if (data.tagName === "iframe" && removeNonEmbedIframe(node)) return;
  if (data.tagName === "img") handleSanitizedImage(node);
});

type SanitizeSnapshot = {
  settings: ParserSettingsView;
  toLight: boolean;
  engine: ColorAdaptEngine;
};

let activeSanitizeSnapshot: SanitizeSnapshot | null = null;

function getSanitizeSnapshot(): SanitizeSnapshot {
  if (activeSanitizeSnapshot) return activeSanitizeSnapshot;
  const settings = currentParserSettings();
  return {
    settings,
    toLight: get(ColorSchemeTypeStore) !== "dark",
    engine: settings.colorAdaptEngine ?? "oklch",
  };
}

const BG_IMAGE_URL_RE = /background(-image)?:\s*url\([^)]*\);?/gi;

/**
 * Strips background image URLs and adapts an inline style attribute.
 * 배경 이미지 URL을 제거하고 인라인 스타일 속성을 조정함.
 *
 * @param data - Attribute data. 속성 데이터.
 */
function adaptStyleAttr(data: SanitizedAttributeInfo): void {
  if (!data.attrValue) return;
  const { settings, toLight, engine } = getSanitizeSnapshot();
  if (settings.hideAllImages) {
    // Remove background-image property from inline styles
    data.attrValue = data.attrValue.replace(BG_IMAGE_URL_RE, "");
    // Also remove background property if it contains url()
    if (data.attrValue.includes("url(")) {
      data.attrValue = data.attrValue
        .split(";")
        .filter((decl) => {
          const lower = decl.trim().toLowerCase();
          return !(lower.startsWith("background:") && lower.includes("url("));
        })
        .join(";");
    }
  }

  // Automatically adapt inline style colors to the current theme
  if (settings.autoColorAdapt && data.attrValue) {
    data.attrValue = adaptInlineStyle(data.attrValue, toLight, engine);
  }
}

/**
 * Adapts a background-color attribute value.
 * 배경색 속성 값을 조정함.
 *
 * @param data - Attribute data. 속성 데이터.
 */
function adaptBgColorAttr(data: SanitizedAttributeInfo): void {
  if (!data.attrValue) return;
  const { settings, toLight, engine } = getSanitizeSnapshot();
  if (settings.autoColorAdapt) {
    data.attrValue = adaptSingleColor(data.attrValue, "bg", toLight, engine);
  }
}

/**
 * Adapts a foreground color attribute value.
 * 전경색 속성 값을 조정함.
 *
 * @param data - Attribute data. 속성 데이터.
 */
function adaptColorAttr(data: SanitizedAttributeInfo): void {
  if (!data.attrValue) return;
  const { settings, toLight, engine } = getSanitizeSnapshot();
  if (settings.autoColorAdapt) {
    data.attrValue = adaptSingleColor(data.attrValue, "fg", toLight, engine);
  }
}

function scopeClassAttr(data: SanitizedAttributeInfo): void {
  const raw = data.attrValue;
  if (!raw) return;
  const cached = scopedClassCache.get(raw);
  if (cached !== undefined) {
    data.attrValue = cached;
    return;
  }
  const scoped = raw
    .split(" ")
    .map((v) =>
      v.startsWith("hljs") || v.startsWith("x-risu-") ? v : "x-risu-" + v,
    )
    .join(" ");
  scopedClassCache.set(raw, scoped);
  data.attrValue = scoped;
}

/**
 * Opens external links in a new tab and blanks unsafe hrefs.
 * 외부 링크는 새 탭에서 열고 안전하지 않은 href는 비움.
 *
 * @param node - Anchor element. 앵커 요소.
 * @param data - Attribute data. 속성 데이터.
 */
function handleHrefAttr(
  node: Element,
  data: SanitizedAttributeInfo,
): void {
  if (
    data.attrValue.startsWith("http://") ||
    data.attrValue.startsWith("https://")
  ) {
    node.setAttribute("target", "_blank");
    return;
  }
  data.attrValue = "";
}

const MEDIA_SRC_TAGS = new Set(["IMG", "SOURCE", "VIDEO", "AUDIO", "STYLE"]);

DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
  switch (data.attrName) {
    case "style":
      adaptStyleAttr(data);
      break;
    case "bgcolor":
      adaptBgColorAttr(data);
      break;
    case "color":
      adaptColorAttr(data);
      break;
    case "class":
      scopeClassAttr(data);
      break;
    case "href":
      handleHrefAttr(node, data);
      break;
    case "src":
      if (
        MEDIA_SRC_TAGS.has(node.nodeName) &&
        shouldForceKeepMediaSrc(data.attrValue, isTauri)
      ) {
        data.forceKeepAttr = true;
      }
      break;
  }
});

const replacements = [
  "{", //0xE9B8
  "}", //0xE9B9
  "(", //0xE9BA
  ")", //0xE9BB
  "&lt;", //0xE9BC
  "&gt;", //0xE9BD
  ":", //0xE9BE
  ";", //0xE9BF
];

/**
 * Restores placeholder characters back to their literal symbols.
 * 플레이스홀더 문자를 다시 리터럴 기호로 복원함.
 *
 * @param text - Text with placeholders. 플레이스홀더가 들어간 텍스트.
 * @returns Unescaped text. 이스케이프가 풀린 텍스트.
 */
export function risuUnescape(text: string): string {
  return text.replace(/[\uE9b8-\uE9bf]/g, (f) => {
    const index = f.charCodeAt(0) - 0xe9b8;
    return replacements[index];
  });
}

/**
 * Escapes literal curly brace and parenthesis characters into placeholders.
 * 리터럴 중괄호/괄호 문자를 플레이스홀더로 이스케이프함.
 *
 * @param text - Text to escape. 이스케이프할 텍스트.
 * @returns Escaped text. 이스케이프된 텍스트.
 */
export { risuEscape };

function renderKaTeX(text: string): string {
  if (!text.includes("$$") || !loadedKatex) return text;
  const katexInstance = loadedKatex;
  return text.replace(/\$\$(.*?)\$\$/gs, (match: string, content: string) => {
    const cached = katexRenderCache.get(content);
    if (cached !== undefined) return cached;
    try {
      const decoded = content
        .replace(/\uE9b8/gu, "{")
        .replace(/\uE9b9/gu, "}")
        .replace(/\uE9ba/gu, "(")
        .replace(/\uE9bb/gu, ")");
      const rendered = katexInstance.renderToString(decoded, {
        displayMode: false,
        throwOnError: true,
        output: "mathml",
      });
      katexRenderCache.set(content, rendered);
      return rendered;
    } catch (error) {
      console.error("KaTeX render error:", error);
      return match;
    }
  });
}

const QUOTE_PLACEHOLDER_RE = /[\uE9b0-\uE9b3]/gu;
const SMART_QUOTE_RE = /[“”‘’]/g;

/**
 * Replaces all quote placeholders with the configured quote characters in one pass.
 * 모든 따옴표 플레이스홀더를 단일 패스로 설정된 따옴표 문자로 바꿈.
 *
 * @param text - Markdown output. 마크다운 출력.
 * @param quotes - Quote characters. 따옴표 문자들.
 * @returns Text with plain quotes. 일반 따옴표로 바뀐 텍스트.
 */
function replaceQuotePairs(text: string, quotes: string[]): string {
  return text.replace(
    QUOTE_PLACEHOLDER_RE,
    (ch) => quotes[ch.charCodeAt(0) - 0xe9b0] ?? ch,
  );
}

/**
 * Wraps quoted spans into blockquote markup.
 * 인용 구간을 인용문 마크업으로 감쌈.
 *
 * @param text - Markdown output. 마크다운 출력.
 * @param quotes - Quote characters. 따옴표 문자들.
 * @returns Text with blockquote markup. 인용문 마크업이 들어간 텍스트.
 */
function applyBlockquoteStyling(text: string, quotes: string[]): string {
  return text
    .replace(/\uE9b0([^\uE9b1\n]+)\uE9b1/gu, (full: string, content: string) => {
      const marked = content.replace(/[\uE9b2\uE9b3]/gu, (ch) =>
        ch === "\uE9b2"
          ? '<mark risu-mark="quote1">' + quotes[2]
          : quotes[3] + "</mark>",
      );
      return `<br><br><mark risu-mark="blockquote2">${quotes[0]}${marked}${quotes[1]}</mark><br><br>`;
    })
    .replace(/\uE9b2([^\uE9b3\n]+)\uE9b3/gu, (full: string, content: string) => {
      return `<br><br><mark risu-mark="blockquote1">${quotes[2]}${content}${quotes[3]}</mark><br><br>`;
    });
}

/**
 * Wraps unstyled quote spans in highlight marks in a single pass.
 * 스타일 없는 인용 구간을 단일 패스로 하이라이트 마크로 감쌈.
 *
 * @param text - Markdown output. 마크다운 출력.
 * @param quotes - Quote characters. 따옴표 문자들.
 * @returns Text with quote marks. 따옴표 마크가 들어간 텍스트.
 */
function wrapQuoteMarks(text: string, quotes: string[]): string {
  return text.replace(QUOTE_PLACEHOLDER_RE, (ch) => {
    switch (ch.charCodeAt(0)) {
      case 0xe9b0:
        return '<mark risu-mark="quote2">' + quotes[0];
      case 0xe9b1:
        return quotes[1] + "</mark>";
      case 0xe9b2:
        return '<mark risu-mark="quote1">' + quotes[2];
      case 0xe9b3:
        return quotes[3] + "</mark>";
      default:
        return ch;
    }
  });
}

/**
 * Renders markdown through the given markdown-it instance with quote styling.
 * 지정된 markdown-it 인스턴스로 마크다운을 렌더링하고 따옴표 스타일을 적용함.
 *
 * @param mdInstance - Markdown-it instance. markdown-it 인스턴스.
 * @param data - Markdown source. 마크다운 원본.
 * @returns Rendered HTML. 렌더링된 HTML.
 */
function renderMarkdown(mdInstance: MarkdownItInstance, data: string): string {
  const settings = currentParserSettings();
  let quotes = ["“", "”", "‘", "’"];
  if (settings.customQuotes) {
    quotes = settings.customQuotesData ?? quotes;
  }

  const withKaTeX = renderKaTeX(data);
  const normalizedQuotes = withKaTeX.replace(SMART_QUOTE_RE, (ch) =>
    ch === "“" || ch === "”" ? '"' : "'",
  );
  let text = risuUnescape(mdInstance.render(normalizedQuotes));

  if (settings.unformatQuotes) {
    text = replaceQuotePairs(text, quotes);
  } else if (settings.blockquoteStyling) {
    text = applyBlockquoteStyling(text, quotes);
    //clean up any unmatched quote marks
    text = replaceQuotePairs(text, quotes);
  } else {
    text = wrapQuoteMarks(text, quotes);
  }

  return text;
}

type HljsLanguageFn = Parameters<typeof HljsCoreType.registerLanguage>[1];
type HljsLanguageModule = { default: HljsLanguageFn };

type HljsEntry = {
  fileExt: string;
  lang: string;
  load?: () => Promise<HljsLanguageModule>;
};

const HLJS_ALIAS_FILE_EXT = "alias";

const HLJS_ENTRIES: Record<string, HljsEntry | undefined> = {
  bash: { fileExt: "sh", lang: "bash", load: () => import("highlight.js/lib/languages/bash") },
  c: { fileExt: HLJS_ALIAS_FILE_EXT, lang: "cpp", load: () => import("highlight.js/lib/languages/cpp") },
  cpp: { fileExt: HLJS_ALIAS_FILE_EXT, lang: "cpp", load: () => import("highlight.js/lib/languages/cpp") },
  cs: { fileExt: "cs", lang: "csharp", load: () => import("highlight.js/lib/languages/csharp") },
  csharp: { fileExt: "cs", lang: "csharp", load: () => import("highlight.js/lib/languages/csharp") },
  css: { fileExt: "css", lang: "css", load: () => import("highlight.js/lib/languages/css") },
  dart: { fileExt: "dart", lang: "dart", load: () => import("highlight.js/lib/languages/dart") },
  html: { fileExt: HLJS_ALIAS_FILE_EXT, lang: "xml", load: () => import("highlight.js/lib/languages/xml") },
  svg: { fileExt: HLJS_ALIAS_FILE_EXT, lang: "xml", load: () => import("highlight.js/lib/languages/xml") },
  xml: { fileExt: HLJS_ALIAS_FILE_EXT, lang: "xml", load: () => import("highlight.js/lib/languages/xml") },
  java: { fileExt: "java", lang: "java", load: () => import("highlight.js/lib/languages/java") },
  js: { fileExt: "js", lang: "javascript", load: () => import("highlight.js/lib/languages/javascript") },
  jsx: { fileExt: "js", lang: "javascript", load: () => import("highlight.js/lib/languages/javascript") },
  javascript: { fileExt: "js", lang: "javascript", load: () => import("highlight.js/lib/languages/javascript") },
  json: { fileExt: "json", lang: "json", load: () => import("highlight.js/lib/languages/json") },
  lua: { fileExt: "lua", lang: "lua", load: () => import("highlight.js/lib/languages/lua") },
  markdown: { fileExt: "md", lang: "markdown", load: () => import("highlight.js/lib/languages/markdown") },
  md: { fileExt: "md", lang: "markdown", load: () => import("highlight.js/lib/languages/markdown") },
  py: { fileExt: "py", lang: "python", load: () => import("highlight.js/lib/languages/python") },
  python: { fileExt: "py", lang: "python", load: () => import("highlight.js/lib/languages/python") },
  rust: { fileExt: "rs", lang: "rust", load: () => import("highlight.js/lib/languages/rust") },
  shell: { fileExt: "sh", lang: "shell", load: () => import("highlight.js/lib/languages/shell") },
  ts: { fileExt: "ts", lang: "typescript", load: () => import("highlight.js/lib/languages/typescript") },
  tsx: { fileExt: "ts", lang: "typescript", load: () => import("highlight.js/lib/languages/typescript") },
  typescript: { fileExt: "ts", lang: "typescript", load: () => import("highlight.js/lib/languages/typescript") },
  txt: { fileExt: HLJS_ALIAS_FILE_EXT, lang: "plaintext", load: () => import("highlight.js/lib/languages/plaintext") },
  vtt: { fileExt: HLJS_ALIAS_FILE_EXT, lang: "plaintext", load: () => import("highlight.js/lib/languages/plaintext") },
  yaml: { fileExt: "yml", lang: "yaml", load: () => import("highlight.js/lib/languages/yaml") },
  risuerror: { fileExt: "error", lang: "error" },
};

/**
 * Resolves a highlight.js language alias to its registration details.
 * 하이라이트js 언어 별칭을 등록 정보로 해석함.
 *
 * @param alias - Language alias from the code fence. 코드 펜스의 언어 별칭.
 * @returns Language name, file extension, and lazy module. 언어 이름, 파일 확장자, 지연 로드 모듈.
 */
async function resolveHljsEntry(alias: string): Promise<{
  lang: string;
  fileExt: string;
  module: HljsLanguageModule | null;
}> {
  const entry = HLJS_ENTRIES[alias];
  if (!entry) return { lang: "none", fileExt: "none", module: null };

  const fileExt = entry.fileExt === HLJS_ALIAS_FILE_EXT ? alias : entry.fileExt;
  if (!entry.load || loadedHljs?.getLanguage(entry.lang)) {
    return { lang: entry.lang, fileExt, module: null };
  }

  return { lang: entry.lang, fileExt, module: await entry.load() };
}

const HLJS_PLACEHOLDER_RE =
  /<pre-hljs-placeholder lang="(.+?)">(.+?)<\/pre-hljs-placeholder>/gms;

/**
 * Formats one highlight placeholder into escaped, error, or highlighted HTML.
 * 단일 하이라이트 플레이스홀더를 이스케이프/에러/강조 HTML로 포맷함.
 *
 * @param code - Code content. 코드 내용.
 * @param resolved - Resolved language and file extension label. 해석된 언어와 파일 확장자 레이블.
 * @returns Rendered HTML block. 렌더링된 HTML 블록.
 */
function formatHighlightedCode(
  code: string,
  resolved: { lang: string; fileExt: string },
): string {
  const { lang, fileExt } = resolved;
  if (lang === "none") {
    return `<pre><code>${md.utils.escapeHtml(code)}</code></pre>`;
  }
  if (lang === "error") {
    return `<div class="risu-error"><h1>${m.error()}</h1>${md.utils.escapeHtml(code)}</div>`;
  }
  const cacheKey = `${lang}\0${fileExt}\0${code}`;
  const cached = hljsRenderCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const hljsInstance = loadedHljs;
  if (!hljsInstance) {
    return `<pre><code>${md.utils.escapeHtml(code)}</code></pre>`;
  }
  const highlighted = hljsInstance.highlight(code, {
    language: lang,
    ignoreIllegals: true,
  }).value;
  const html = `<pre class="hljs" x-hl-lang="${fileExt}"><code>${highlighted}</code></pre>`;
  hljsRenderCache.set(cacheKey, html);
  return html;
}

/**
 * Renders markdown and replaces highlight.js code placeholders lazily in a
 * single replacement pass after loading all needed grammars in parallel.
 * 마크다운을 렌더링하고 필요한 언어 문법을 병렬로 로드한 뒤 단일 패스로
 * 하이라이트js 코드 플레이스홀더를 치환함.
 *
 * @param data - Markdown source. 마크다운 원본.
 * @returns Rendered HTML with highlighted code. 코드가 강조된 렌더링 HTML.
 */
export async function renderHighlightableMarkdown(
  data: string,
): Promise<string> {
  if (data.includes("$$")) {
    await ensureKatexLoaded();
  }
  const rendered = renderMarkdown(mdHighlight, data);
  if (!rendered.includes("<pre-hljs-placeholder")) return rendered;

  const aliases = new Set<string>();
  for (const match of rendered.matchAll(HLJS_PLACEHOLDER_RE)) {
    const alias = match[1];
    if (alias) aliases.add(alias);
  }
  if (aliases.size === 0) return rendered;

  const hljsInstance = await ensureHljsLoaded();
  const resolvedMap = new Map<string, { lang: string; fileExt: string }>();
  await Promise.all(
    Array.from(aliases, async (alias) => {
      try {
        const resolved = await resolveHljsEntry(alias);
        if (resolved.module) {
          hljsInstance.registerLanguage(resolved.lang, resolved.module.default);
        }
        resolvedMap.set(alias, {
          lang: resolved.lang,
          fileExt: resolved.fileExt,
        });
      } catch {
        // Ignore malformed language aliases and leave the placeholder intact.
      }
    }),
  );

  return rendered.replace(
    HLJS_PLACEHOLDER_RE,
    (full: string, alias: string, code: string) => {
      const resolved = resolvedMap.get(alias);
      if (!resolved) return full;
      try {
        return formatHighlightedCode(code, resolved);
      } catch {
        return full;
      }
    },
  );
}

const trimPurifyConfig = {
  ADD_TAGS: [
    "iframe",
    "style",
    "risu-style",
    "x-em",
    "annotation",
    "semantics",
    "mrow",
    "mi",
    "mo",
    "mn",
    "msup",
    "msub",
    "mfrac",
    "msqrt",
  ],
  ADD_ATTR: [
    "allow",
    "allowfullscreen",
    "frameborder",
    "scrolling",
    "risu-btn",
    "risu-ctrl",
    "risu-form",
    "risu-trigger",
    "risu-mark",
    "risu-id",
    "x-hl-lang",
    "x-hl-text",
  ],
};

// Onboarding HTML can bind clicks/inputs to chat variables, so it gets the
// regular message config plus the two binding attributes. Messages never do.
const onboardingPurifyConfig = {
  ...trimPurifyConfig,
  ADD_ATTR: [
    ...trimPurifyConfig.ADD_ATTR,
    "risu-change-var-name",
    "risu-change-var-value",
  ],
};

const DECODED_STYLE_CACHE_MAX = 64;
const DECODED_STYLE_CACHE_MAX_CHARS = 256 * 1024;
const decodedStyleCache = new LRUCache<
  string,
  { css?: string; fallback?: string }
>({
  max: DECODED_STYLE_CACHE_MAX,
  maxSize: DECODED_STYLE_CACHE_MAX_CHARS,
  sizeCalculation: (value) =>
    (value.css?.length ?? 0) + (value.fallback?.length ?? 0) + 1,
});

const SCOPE_SELECTOR_CACHE_MAX = 512;
const scopeSelectorCache = new LRUCache<string, string>({
  max: SCOPE_SELECTOR_CACHE_MAX,
});

/**
 * Computes the cache key for static decoded `<style>` blocks based on active
 * color adaptation and error-reporting settings.
 * 활성 색상 조정 및 오류 표시 설정을 기반으로 정적 `<style>` 블록의 캐시 키를
 * 계산함.
 *
 * @param hexText - Hex-encoded CSS body. hex 인코딩된 CSS 본문.
 * @returns Cache key string. 캐시 키 문자열.
 */
function buildDecodedStyleCacheKey(hexText: string): string {
  const settings = currentParserSettings();
  const isDark = settings.autoColorAdapt
    ? get(ColorSchemeTypeStore) === "dark"
    : false;
  const engine = settings.autoColorAdapt
    ? (settings.colorAdaptEngine ?? "oklch")
    : "";
  return `${settings.autoColorAdapt ? 1 : 0}|${isDark ? 1 : 0}|${engine}|${settings.returnCSSError ? 1 : 0}|${hexText}`;
}

/**
 * Stores a decoded CSS style result in the bounded LRU cache.
 * 디코딩된 CSS 스타일 결과를 크기 제한 LRU 캐시에 저장함.
 *
 * @param key - Cache key. 캐시 키.
 * @param value - Decoded style payload. 디코딩된 스타일 결과.
 */
function storeDecodedStyleCache(
  key: string,
  value: { css?: string; fallback?: string },
): void {
  decodedStyleCache.set(key, value);
}

/**
 * Looks up and promotes a cached decoded style result in the LRU cache.
 * LRU 캐시에서 디코딩된 스타일 결과를 조회하고 최신 위치로 갱신함.
 *
 * @param key - Cache key. 캐시 키.
 * @returns Cached style result or `undefined`. 캐시된 스타일 결과 또는 `undefined`.
 */
function readCachedDecodedStyle(
  key: string,
): { css?: string; fallback?: string } | undefined {
  return decodedStyleCache.get(key);
}

/**
 * Adapts colors, scopes selectors, and compresses one CSS stylesheet string.
 * CSS 스타일시트 문자열의 색상을 조정하고 선택자를 스코프한 뒤 압축함.
 *
 * @param rawCss - Resolved CSS source text. 해석된 CSS 원본 문자열.
 * @returns Compressed scoped CSS payload. 압축된 스코프 CSS 결과.
 */
function compileScopedStyle(rawCss: string): { css: string } {
  let text = rawCss;
  if (currentParserSettings().autoColorAdapt) {
    const isDark = get(ColorSchemeTypeStore) === "dark";
    const engine = currentParserSettings().colorAdaptEngine ?? "oklch";
    text = adaptFullCssText(text, !isDark, engine);
  }
  const ast = css.parse(text);
  const rules = ast.stylesheet.rules;
  const scopedRules: typeof rules = [];
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (
      rule.type === "import" &&
      "import" in rule &&
      typeof rule.import === "string"
    ) {
      hoistChatCssImport(rule.import);
      continue;
    }
    scopedRules.push(decodeStyleRule(rule));
  }
  ast.stylesheet.rules = scopedRules;
  return {
    css: css.stringify(ast, {
      indent: "",
      compress: true,
    }),
  };
}

/**
 * Decodes one sanitized <risu-style> body without reparsing the resulting CSS
 * as HTML. This preserves CSS containing markup-like text or SVG data URIs.
 * Static blocks (without `{{`) are memoized in a bounded LRU cache.
 */
function decodeStyleContent(hexText: string): {
  css?: string;
  fallback?: string;
} {
  try {
    const rawText = Buffer.from(hexText, "hex").toString("utf-8");
    const isStatic = !rawText.includes("{{");
    const cacheKey = isStatic ? buildDecodedStyleCacheKey(hexText) : "";
    const cached = isStatic ? readCachedDecodedStyle(cacheKey) : undefined;
    if (cached !== undefined) return cached;

    const text = isStatic ? rawText : risuChatParser(rawText);
    const result = compileScopedStyle(text);
    if (isStatic) storeDecodedStyleCache(cacheKey, result);
    return result;
  } catch (error) {
    if (currentParserSettings().returnCSSError) {
      return { fallback: `CSS ERROR: ${error}` };
    }

    return { fallback: "" };
  }
}

const styleRegex = /<style>(.+?)<\/style>/gms;

/**
 * Encodes `<style>` bodies into hex-encoded `<risu-style>` placeholders.
 * `<style>` 본체를 hex 인코딩된 `<risu-style>` 플레이스홀더로 변환함.
 *
 * @param txt - Markdown source. 마크다운 원본.
 * @returns Text with encoded style blocks. 인코딩된 스타일 블록이 들어간 텍스트.
 */
export function encodeStyle(txt: string): string {
  if (!txt.includes("<style>")) return txt;
  return txt.replaceAll(styleRegex, (f: string, c1: string) => {
    return "<risu-style>" + Buffer.from(c1).toString("hex") + "</risu-style>";
  });
}

const scopeSelectorParser = cssSelectorParser((root) => {
  root.walkClasses((classes) => {
    if (!classes.value.startsWith("x-risu-")) {
      classes.value = "x-risu-" + classes.value;
    }
  });
});

/**
 * Prefixes one CSS selector with the `.chattext` scope and adapts class names,
 * caching results in a bounded LRU cache.
 * 하나의 CSS 선택자에 `.chattext` 스코프를 붙이고 클래스 이름을 조정하며
 * 결과를 크기 제한 LRU 캐시에 저장함.
 *
 * @param selector - Raw selector. 원본 선택자.
 * @returns Scoped selector. 스코프가 붙은 선택자.
 */
function scopeSelector(selector: string): string {
  const cached = scopeSelectorCache.get(selector);
  if (cached !== undefined) return cached;
  const scoped = ".chattext " + scopeSelectorParser.processSync(selector);
  scopeSelectorCache.set(selector, scoped);
  return scoped;
}

/**
 * Maps a CSS property name to its color adaptation role.
 * CSS 속성 이름을 색상 조정 역할에 매핑함.
 *
 * @param prop - Lowercased property name. 소문자 변환된 속성 이름.
 * @returns Color role or `null`. 색상 역할 또는 `null`.
 */
function resolveColorRole(prop: string): ColorRole | null {
  if (
    prop === "background" ||
    prop === "background-color" ||
    prop === "background-image"
  ) {
    return "bg";
  }
  if (prop === "color") return "fg";
  if (
    prop.includes("border") ||
    prop.includes("outline") ||
    prop === "box-shadow" ||
    prop === "text-shadow"
  ) {
    return "border";
  }
  return null;
}

/**
 * Adapts one declaration value to the current color scheme.
 * 하나의 선언 값을 현재 색상 스킴에 맞게 조정함.
 *
 * @param decl - Declaration node. 선언 노드.
 * @param isDark - Whether the dark scheme is active. 다크 스킴 활성 여부.
 * @param engine - Color adaptation engine. 색상 조정 엔진.
 */
function adaptDeclarationColor(
  decl: CssDeclarationAST,
  isDark: boolean,
  engine: ColorAdaptEngine,
): void {
  if (!decl.property || !decl.value) return;

  const role = resolveColorRole(decl.property.toLowerCase());
  if (role) decl.value = adaptCssValue(decl.value, role, !isDark, engine);
}

/**
 * Adapts all declarations of a CSS rule to the current color scheme.
 * CSS 규칙의 모든 선언을 현재 색상 스킴에 맞게 조정함.
 *
 * @param rule - Rule node. 규칙 노드.
 */
function adaptRuleDeclarations(rule: CssRuleAST): void {
  const isDark = get(ColorSchemeTypeStore) === "dark";
  const engine = currentParserSettings().colorAdaptEngine ?? "oklch";
  for (let j = 0; j < rule.declarations.length; j++) {
    const decl = rule.declarations[j];
    if (decl.type !== "declaration") continue;
    adaptDeclarationColor(decl, isDark, engine);
  }
}

/**
 * Scopes selectors and adapts colors of a single CSS rule.
 * 단일 CSS 규칙의 선택자를 스코프하고 색상을 조정함.
 *
 * @param rule - Rule node. 규칙 노드.
 */
function decodeCssRule(rule: CssRuleAST): void {
  for (let i = 0; i < rule.selectors.length; i++) {
    const slt = rule.selectors[i];
    if (slt) rule.selectors[i] = scopeSelector(slt);
  }

  if (currentParserSettings().autoColorAdapt) {
    adaptRuleDeclarations(rule);
  }
}

/**
 * Recursively scopes selectors and adapts colors of a decoded CSS rule.
 * 디코드된 CSS 규칙의 선택자를 재귀적으로 스코프하고 색상을 조정함.
 *
 * @param rule - CSS AST node. CSS AST 노드.
 * @returns The same rule node. 동일한 규칙 노드.
 */
function decodeStyleRule<T extends CssAtRuleAST | CssDeclarationAST>(
  rule: T,
): T {
  if (rule.type === "rule") decodeCssRule(rule);
  if (
    rule.type === "media" ||
    rule.type === "supports" ||
    rule.type === "document" ||
    rule.type === "host" ||
    rule.type === "container"
  ) {
    for (let i = 0; i < rule.rules.length; i++) {
      rule.rules[i] = decodeStyleRule(rule.rules[i]);
    }
  }

  if (rule.type === "import" && rule.import.startsWith("data:")) {
    rule.import = "data:,";
  }

  return rule;
}

/**
 * Sanitizes markdown output and rewrites encoded `<risu-style>` blocks.
 * 마크다운 출력을 새니티즈하고 인코딩된 `<risu-style>` 블록을 다시 씀.
 *
 * @param data - Markdown HTML. 마크다운 HTML.
 * @param purifyConfig - DOMPurify config. DOMPurify 설정.
 * @param settings - Optional settings snapshot. 선택적 설정 스냅샷.
 * @returns Sanitized HTML. 새니티즈된 HTML.
 */
export function trimMarkdown(
  data: string,
  purifyConfig: typeof trimPurifyConfig = trimPurifyConfig,
  settings?: ParserSettingsView,
) {
  return withParserSettings(settings, () => {
    const previousSnapshot = activeSanitizeSnapshot;
    const current = currentParserSettings();
    activeSanitizeSnapshot = {
      settings: current,
      toLight: get(ColorSchemeTypeStore) !== "dark",
      engine: current.colorAdaptEngine ?? "oklch",
    };
    try {
      if (!data.includes("<risu-style")) {
        return DOMPurify.sanitize(data, purifyConfig);
      }

      const root = DOMPurify.sanitize(data, {
        ...purifyConfig,
        RETURN_DOM: true,
      });
      if (!(root instanceof HTMLElement)) return "";

      for (const el of Array.from(root.querySelectorAll("risu-style"))) {
        const decoded = decodeStyleContent(el.textContent);
        if (decoded.css === undefined) {
          el.replaceWith(
            root.ownerDocument.createTextNode(decoded.fallback ?? ""),
          );
          continue;
        }
        const style = root.ownerDocument.createElement("style");
        style.textContent = decoded.css.replaceAll(/<\/(?=style)/gi, "<\\/");
        el.replaceWith(style);
      }

      return root.innerHTML;
    } finally {
      activeSanitizeSnapshot = previousSnapshot;
    }
  });
}

/** Onboarding purify config exposed for the onboarding parser. 온보딩 파서를 위해 노출하는 온보딩 새니티즈 설정. */
export { onboardingPurifyConfig };

const metaCodes = [
  "\u200B", //zero width space
  "\u200C", //zero width non-joiner
  "\u200D", //zero width joiner
  "\uFEFF", //zero width no-break space
  "\u2060", //word joiner
  "\u180E", //mongolian vowel separator
];

const encodedMetadataCache = new Map<string, string>();

/**
 * Encodes a model short name into zero-width watermark metadata.
 * 모델 약칭을 제로 너비 워터마크 메타데이터로 인코딩함.
 *
 * @param modelShortName - Model short name. 모델 약칭.
 * @returns Encoded zero-width string. 인코딩된 제로 너비 문자열.
 */
function encodeMetadata(modelShortName: string): string {
  const metadata =
    "{" +
    ["risuai", modelShortName.toLocaleLowerCase().replace(/[^a-z]/g, "")].join(
      "|",
    ) +
    "}";

  const cached = encodedMetadataCache.get(metadata);
  if (cached !== undefined) return cached;

  let encodedMetaCode = "";
  for (let i = 0; i < metadata.length; i++) {
    const byte = (metadata.charCodeAt(i) - 97).toString(6).padStart(2, "0");
    for (let j = 0; j < byte.length; j++) {
      encodedMetaCode += metaCodes[Number(byte.charAt(j))];
    }
  }

  encodedMetadataCache.set(metadata, encodedMetaCode);
  if (encodedMetadataCache.size > 64) {
    const oldest = encodedMetadataCache.keys().next();
    if (!oldest.done) encodedMetadataCache.delete(oldest.value);
  }

  return encodedMetaCode;
}

/**
 * Appends watermark metadata to paragraph tags when legally required.
 * 법적으로 요구되는 경우 단락 태그에 워터마크 메타데이터를 추가함.
 *
 * @param data - Rendered HTML. 렌더링된 HTML.
 * @param modelShortName - Model short name. 모델 약칭.
 * @returns HTML with embedded metadata. 메타데이터가 내장된 HTML.
 */
export function addMetadataToElement(data: string, modelShortName: string) {
  if (!aiWatermarkingLawApplies()) return data;

  const encodedMetaCode = encodeMetadata(modelShortName);
  console.log("Encoded metadata:", encodedMetaCode.length, "characters");
  console.log(
    "This requires at least",
    Math.ceil(encodedMetaCode.length / 32),
    "<p> tags to store",
  );

  const d = data.replace(/<p>/g, () => {
    return "<p>" + encodedMetaCode;
  });

  return d + encodedMetaCode;
}

/**
 * Trims leading whitespace of translated lines and re-renders markdown.
 * 번역된 행들의 선행 공백을 자르고 마크다운을 다시 렌더링함.
 *
 * @param data - Translated markdown. 번역된 마크다운.
 * @returns Rendered HTML. 렌더링된 HTML.
 */
export async function postTranslationParse(data: string): Promise<string> {
  const lines = data.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const trimed = lines[i].trim();
    if (trimed.startsWith("<")) lines[i] = trimed;
  }

  return renderHighlightableMarkdown(lines.join("\n"));
}

/**
 * Sanitizes markdown for safe plain display without links or styles.
 * 링크와 스타일 없이 안전하게 표시하기 위해 마크다운을 새니티즈함.
 *
 * @param data - Markdown source. 마크다운 원본.
 * @param arg - Optional forbid tags. 선택적 금지 태그.
 * @returns Sanitized HTML. 새니티즈된 HTML.
 */
export function parseMarkdownSafe(
  data: string,
  arg: {
    forbidTags?: string[];
  } = {},
) {
  return DOMPurify.sanitize(renderMarkdown(md, data), {
    FORBID_TAGS: ["a", "style", ...(arg.forbidTags || [])],
    FORBID_ATTR: ["style", "href", "class"],
  });
}

/**
 * Applies markdown rendering to a DOM node and its children.
 * DOM 노드와 자식들에 마크다운 렌더링을 적용함.
 *
 * @param node - Node to process. 처리할 노드.
 */
/**
 * Copies inline styles from the source node's parent onto the span.
 * 원본 노드의 부모에서 인라인 스타일을 span으로 복사함.
 *
 * @param span - Replacement span. 대체할 span.
 * @param node - Source node. 원본 노드.
 */
function inheritParentStyle(span: HTMLSpanElement, node: Node): void {
  const parent = node.parentNode;
  if (!(parent instanceof HTMLElement)) return;

  const parentStyle = parent.style;
  for (let i = 0; i < parentStyle.length; i++) {
    span.style.setProperty(
      parentStyle[i],
      parentStyle.getPropertyValue(parentStyle[i]),
    );
  }
}

/**
 * Replaces a text node with its rendered markdown when they differ.
 * 텍스트 노드가 렌더링된 마크다운과 다를 때 thereof 교체함.
 *
 * @param node - Text node. 텍스트 노드.
 */
function applyMarkdownToTextNode(node: Node): void {
  const text = node.textContent;
  if (!text) return;

  const markdown = renderMarkdown(md, text);
  if (markdown === text) return;

  const span = document.createElement("span");
  span.innerHTML = DOMPurify.sanitize(markdown);

  // inherit inline style from the parent node
  inheritParentStyle(span, node);

  if (node instanceof CharacterData) node.replaceWith(span);
}

/**
 * Applies markdown rendering to a DOM node and its children.
 * DOM 노드와 자식들에 마크다운 렌더링을 적용함.
 *
 * @param node - Node to process. 처리할 노드.
 */
export function applyMarkdownToNode(node: Node) {
  if (node.nodeType === Node.TEXT_NODE) {
    applyMarkdownToTextNode(node);
  } else {
    for (const child of node.childNodes) applyMarkdownToNode(child);
  }
}