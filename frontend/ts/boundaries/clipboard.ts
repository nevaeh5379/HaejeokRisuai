/**
 * Reports whether the current browser clipboard exposes the rich `write` API.
 * 현재 브라우저 클립보드가 리치 `write` API를 제공하는지 반환함.
 *
 * @returns `true` when `navigator.clipboard.write` is callable. `navigator.clipboard.write`가 호출 가능하면 `true`.
 */
export function hasRichClipboardWrite(): boolean {
  const clipboardWrite: unknown = window.navigator.clipboard.write;
  return typeof clipboardWrite === "function";
}
