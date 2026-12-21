import type { Action } from "svelte/action";

/**
 * Applies pre-sanitized HTML to an element and updates it whenever the value changes.
 * 사전에 새니타이즈된 HTML을 요소에 적용하고 값이 바뀔 때마다 갱신합니다.
 *
 * @param node - Target element receiving the sanitized HTML. 새니타이즈된 HTML을 받을 대상 요소입니다.
 * @param html - Sanitized HTML string. 새니타이즈된 HTML 문자열입니다.
 * @returns Action lifecycle with an update handler. 업데이트 핸들러가 포함된 액션 생명주기입니다.
 */
export const safeHtml: Action<HTMLElement, string> = (node, html) => {
  node.innerHTML = html;
  return {
    update(nextHtml: string) {
      node.innerHTML = nextHtml;
    },
  };
};
