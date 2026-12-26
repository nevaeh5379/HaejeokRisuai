/**
 * Bounded string LRU cache tracking both entry count and total character budget
 * to prevent memory growth on 4GB RAM devices.
 * 4GB RAM 기기에서 메모리 증가를 방지하기 위해 항목 수와 총 문자 예산을 함께
 * 추적하는 상한 문자열 LRU 캐시.
 */
export class BoundedStringLru {
  private readonly entries = new Map<string, string>();
  private readonly maxEntries: number;
  private readonly maxChars: number;
  private totalChars = 0;

  constructor(maxEntries: number, maxChars: number) {
    this.maxEntries = maxEntries;
    this.maxChars = maxChars;
  }

  /**
   * Returns a cached value and refreshes its recency order.
   * 캐시된 값을 반환하고 최근 사용 순서를 갱신함.
   *
   * @param key - Cache key. 캐시 키.
   * @returns Cached string, or `undefined` on miss. 캐시된 문자열, 미스 시 `undefined`.
   */
  get(key: string): string | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  /**
   * Stores a string entry, evicting oldest entries when over budget.
   * 문자열 항목을 저장하며 예산 초과 시 가장 오래된 항목을 제거함.
   *
   * @param key - Cache key. 캐시 키.
   * @param value - String value to cache. 캐시할 문자열 값.
   */
  set(key: string, value: string): void {
    const cost = key.length + value.length;
    if (cost > this.maxChars / 2) return;
    while (
      this.entries.size >= this.maxEntries ||
      this.totalChars + cost > this.maxChars
    ) {
      const oldest = this.entries.entries().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value[0]);
      this.totalChars -= oldest.value[0].length + oldest.value[1].length;
    }
    this.entries.set(key, value);
    this.totalChars += cost;
  }
}

export const scopedClassCache = new BoundedStringLru(128, 32_768);
export const katexRenderCache = new BoundedStringLru(32, 65_536);
export const hljsRenderCache = new BoundedStringLru(64, 262_144);

const hoistedChatImports = new Set<string>();

/**
 * Hoists unique `@import` rules into a single shared `<style>` element in
 * `document.head` so repeated per-message font imports do not register
 * hundreds of duplicate `@font-face` entries.
 * 메시지마다 반복되는 `@import` 규칙을 `document.head`의 단일 공유 `<style>`
 * 요소로 한 번만 올려 중복 `@font-face` 등록을 방지함.
 *
 * @param importText - Raw `@import` rule text. 원본 `@import` 규칙 문자열.
 */
export function hoistChatCssImport(importText: string): void {
  if (typeof document === "undefined") return;
  const normalized = importText.trim();
  if (!normalized || hoistedChatImports.has(normalized)) return;
  hoistedChatImports.add(normalized);

  let styleEl = document.getElementById("risu-chat-imports");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "risu-chat-imports";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = `${styleEl.textContent}@import ${normalized};\n`;
}
