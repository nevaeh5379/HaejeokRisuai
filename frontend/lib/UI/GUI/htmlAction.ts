import type { Action } from "svelte/action";

/**
 * Applies raw HTML to a host element and updates it when the HTML changes.
 * 원시 HTML을 호스트 요소에 적용하고 HTML이 변경될 때 갱신합니다.
 *
 * @param node - Target element receiving the HTML. HTML을 받을 대상 요소입니다.
 * @param html - HTML markup to render. 렌더링할 HTML 마크업입니다.
 * @returns Action lifecycle with an update handler. 업데이트 핸들러가 포함된 액션 생명주기입니다.
 */
export const rawHtml: Action<HTMLElement, string> = (node, html) => {
  node.innerHTML = html;
  return {
    /**
     * Replaces the host content with updated HTML.
     * 갱신된 HTML로 호스트 내용을 교체합니다.
     *
     * @param nextHtml - Next HTML markup. 다음 HTML 마크업입니다.
     */
    update(nextHtml: string) {
      node.innerHTML = nextHtml;
    },
  };
};
