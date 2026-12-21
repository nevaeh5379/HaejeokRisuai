/**
 * Computes the pane/tab/screen geometry and paints the SVG viewBox and the
 * connecting path between the chat pane body and the active tab.
 *
 * 팬/탭/스크린 기하를 계산하고 채팅 팬 본문과 활성 탭을 잇는 SVG viewBox와
 * 경로를 그립니다.
 *
 * @param context - SVG nodes and measured elements. SVG 노드와 측정할 요소입니다.
 */
function paintPaneSurface(context: {
    node: SVGSVGElement;
    shape: SVGPathElement;
    pane: HTMLElement;
    activeTab: HTMLElement;
    chatScreen: HTMLElement;
}) {
    const { node, shape, pane, activeTab, chatScreen } = context;
    const paneRect = pane.getBoundingClientRect();
    const tabRect = activeTab.getBoundingClientRect();
    const screenRect = chatScreen.getBoundingClientRect();
    const pixelRatio = window.devicePixelRatio || 1;
    const snap = (value: number) =>
        Math.round(value * pixelRatio) / pixelRatio;

    const paneWidth = Math.max(1, snap(paneRect.width));
    const paneHeight = Math.max(1, snap(paneRect.height));
    const bodyLeft = snap(screenRect.left - paneRect.left);
    const bodyRight = snap(screenRect.right - paneRect.left);
    const bodyTop = snap(screenRect.top - paneRect.top);
    const bodyBottom = snap(screenRect.bottom - paneRect.top);
    const bodyRadius = Math.min(
        10,
        (bodyRight - bodyLeft) / 2,
        (bodyBottom - bodyTop) / 2,
    );

    const shoulderWidth = 8;
    const shoulderControl = 4.42;
    const tabTopRadius = 10;
    const tabLeft = snap(tabRect.left - paneRect.left);
    const tabRight = snap(tabRect.right - paneRect.left);
    const tabTop = snap(tabRect.top - paneRect.top);
    const shoulderTop = bodyTop - shoulderWidth;
    const shoulderLeft = tabLeft - shoulderWidth;
    const shoulderRight = tabRight + shoulderWidth;
    const topLeft = tabLeft + tabTopRadius;
    const topRight = tabRight - tabTopRadius;

    node.setAttribute('viewBox', `0 0 ${paneWidth} ${paneHeight}`);
    shape.setAttribute('d', [
        `M ${shoulderLeft} ${bodyTop}`,
        `C ${shoulderLeft + shoulderControl} ${bodyTop} ${tabLeft} ${bodyTop - shoulderControl} ${tabLeft} ${shoulderTop}`,
        `V ${tabTop + tabTopRadius}`,
        `Q ${tabLeft} ${tabTop} ${topLeft} ${tabTop}`,
        `H ${topRight}`,
        `Q ${tabRight} ${tabTop} ${tabRight} ${tabTop + tabTopRadius}`,
        `V ${shoulderTop}`,
        `C ${tabRight} ${bodyTop - shoulderControl} ${shoulderRight - shoulderControl} ${bodyTop} ${shoulderRight} ${bodyTop}`,
        `H ${bodyRight - bodyRadius}`,
        `Q ${bodyRight} ${bodyTop} ${bodyRight} ${bodyTop + bodyRadius}`,
        `V ${bodyBottom - bodyRadius}`,
        `Q ${bodyRight} ${bodyBottom} ${bodyRight - bodyRadius} ${bodyBottom}`,
        `H ${bodyLeft + bodyRadius}`,
        `Q ${bodyLeft} ${bodyBottom} ${bodyLeft} ${bodyBottom - bodyRadius}`,
        `V ${bodyTop + bodyRadius}`,
        `Q ${bodyLeft} ${bodyTop} ${bodyLeft + bodyRadius} ${bodyTop}`,
        `H ${shoulderLeft}`,
        'Z',
    ].join(' '));
}

/**
 * Action factory that keeps the Windows chat-pane SVG surface connected to
 * the active tab while the pane scrolls or resizes.
 *
 * 팬이 스크롤되거나 크기가 변하는 동안 Windows 채팅 팬 SVG 표면을 활성 탭에
 * 이어 붙여 유지하는 액션 팩토리입니다.
 *
 * @remarks
 * The `use:` layout key is a reactive trigger only: its value changes make
 * Svelte call `update`, which reschedules the shape paint. The action
 * therefore declares no parameter for it.
 *
 * @param node - The SVG surface element. SVG 표면 요소입니다.
 * @returns Action lifecycle with update and destroy handlers. 업데이트 및 해제 핸들러가 있는 액션 생명주기입니다.
 */
export function windowsChatPaneSurface(node: SVGSVGElement) {
    const pane = node.closest<HTMLElement>('.default-chat-pane');
    const shape = node.querySelector<SVGPathElement>('[data-chat-pane-shape]');
    if (!pane || !shape) return;

    let updateFrame: number | null = null;
    let observedTab: HTMLElement | null = null;
    let observedScreen: HTMLElement | null = null;

    const observer = new ResizeObserver(() => scheduleUpdate());

    const observeElement = (
        current: HTMLElement | null,
        next: HTMLElement | null,
    ) => {
        if (current === next) return current;
        if (current) observer.unobserve(current);
        if (next) observer.observe(next);
        return next;
    };

    const update = () => {
        updateFrame = null;
        const activeTab = pane.querySelector<HTMLElement>(
            '.rs-chat-tab[data-active="true"]',
        );
        const chatScreen = pane.querySelector<HTMLElement>(
            ':scope > .default-chat-screen',
        );

        observedTab = observeElement(observedTab, activeTab);
        observedScreen = observeElement(observedScreen, chatScreen);
        if (!activeTab || !chatScreen) {
            shape.removeAttribute('d');
            return;
        }

        paintPaneSurface({ node, shape, pane, activeTab, chatScreen });
    };

    const scheduleUpdate = () => {
        if (updateFrame !== null) return;
        updateFrame = requestAnimationFrame(update);
    };

    const tabList = pane.querySelector<HTMLElement>('[data-chat-tab-list]');
    observer.observe(pane);
    tabList?.addEventListener('scroll', scheduleUpdate, { passive: true });
    scheduleUpdate();

    return {
        update() {
            scheduleUpdate();
        },
        destroy() {
            observer.disconnect();
            tabList?.removeEventListener('scroll', scheduleUpdate);
            if (updateFrame !== null) cancelAnimationFrame(updateFrame);
        },
    };
}