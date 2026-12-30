import hljs from "highlight.js/lib/core";
import json from "highlight.js/lib/languages/json";

declare global {
  var __RISU_LEGAL_CONFIGURED__: boolean | undefined;
}

if (!hljs.getLanguage("json")) {
  hljs.registerLanguage("json", json);
}

/**
 * Highlights a JSON string for request log display.
 * 요청 로그 표시용으로 JSON 문자열에 구문 강조를 적용함.
 *
 * @param code - Raw JSON text. 원본 JSON 텍스트.
 * @returns Highlighted HTML. 강조된 HTML.
 */
export function highlightJson(code: string): string {
  try {
    return hljs.highlight(code, { language: "json" }).value;
  } catch {
    return code.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
}

/**
 * Formats JSON text with two-space indentation when parseable.
 * 파싱 가능한 경우 JSON 텍스트를 두 칸 들여쓰기로 포맷함.
 *
 * @param data - Raw JSON text. 원본 JSON 텍스트.
 * @returns Formatted JSON or original text. 포맷된 JSON 또는 원본 텍스트.
 */
export function beautifyJSON(data: string): string {
  try {
    const parsed: unknown = JSON.parse(data);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return data;
  }
}

/**
 * Checks whether legal document configuration is enabled for this build or runtime.
 * 이 빌드 또는 런타임에서 법적 문서 구성이 활성화되었는지 확인함.
 *
 * @returns Whether legal notices are configured. 법적 고지 구성 여부.
 */
export function isLegalConfigured(): boolean {
  return Boolean(
    import.meta.env.HAEJEOK_VITE_LEGAL_CONFIGURED ||
      globalThis.__RISU_LEGAL_CONFIGURED__,
  );
}
