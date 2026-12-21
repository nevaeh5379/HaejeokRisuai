/**
 * Svelte action that writes formatted trigger HTML into a host element.
 * 형식화된 트리거 HTML을 호스트 요소에 기록하는 Svelte 액션입니다.
 *
 * @param node - Host element whose content is managed. / 내용이 관리될 호스트 요소입니다.
 * @param html - Initial HTML content. / 초기 HTML 내용입니다.
 * @returns Action update hook for reactive HTML changes. / 반응형 HTML 변경을 위한 액션 갱신 훅입니다.
 */
export function applyHtmlContent(
    node: HTMLElement,
    html: string,
): { update: (nextHtml: string) => void } {
    node.innerHTML = html;
    return {
        /**
         * Updates the host element HTML content.
         * 호스트 요소의 HTML 내용을 갱신합니다.
         *
         * @param nextHtml - New HTML content. / 새 HTML 내용입니다.
         */
        update(nextHtml: string): void {
            node.innerHTML = nextHtml;
        },
    };
}
