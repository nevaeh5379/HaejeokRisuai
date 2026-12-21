import { tick } from "svelte";
import type Sortable from "sortablejs";
import { sortableOptions } from "src/ts/util/util";
import type { ModuleCatalogEntry } from "./moduleRootItems";

/** Callbacks and getters the sortable controller needs from the host component. sortable 컨트롤러가 호스트 컴포넌트에서 필요로 하는 콜백과 게터입니다. */
export interface ModuleSortableDeps {
    getRootEle: () => HTMLDivElement | undefined;
    getModules: () => ModuleCatalogEntry[];
    getOpenFolders: () => Set<string>;
    getSorted: () => number;
    isSearchActive: () => boolean;
    onRootItemMoved: (oldIndex: number, newIndex: number) => Promise<void>;
    onFolderModulesReordered: (folderId: string, orderedIds: string[]) => Promise<void>;
    onModuleMoved: (moduleId: string, folderId: string | undefined, newIndex: number) => Promise<void>;
    onSortFinished: () => void;
    openFolder: (folderId: string) => void;
}

/**
 * Finds the nearest scrollable ancestor of the root list element.
 * 루트 목록 요소의 가장 가까운 스크롤 가능한 조상을 찾습니다.
 *
 * @param el - Element to inspect. 조사할 요소입니다.
 * @returns The scrollable ancestor, or null/HTML fallback. 스크롤 가능한 조상 또는 null/HTML 대체값입니다.
 */
function findScrollParent(el: HTMLElement | null | undefined): HTMLElement | null {
    let node = el?.parentElement ?? null;
    while (node && node !== document.body && node !== document.documentElement) {
        const style = window.getComputedStyle(node);
        const overflowY = style.overflowY;
        if (
            (overflowY === 'auto' || overflowY === 'scroll') &&
            node.scrollHeight > node.clientHeight
        ) {
            return node;
        }
        node = node.parentElement;
    }
    const scrollingElement = document.scrollingElement;
    if (scrollingElement instanceof HTMLElement) return scrollingElement;
    return document.documentElement;
}

/**
 * Coordinates SortableJS drag-and-drop for the module list with edge auto-scroll.
 * 가장자리 자동 스크롤과 함께 모듈 목록의 SortableJS 드래그 앤 드롭을 조정합니다.
 */
export class ModuleSortableController {
    private readonly deps: ModuleSortableDeps;
    private readonly mergedOptions = {
        ...sortableOptions,
        delay: 0,
        delayOnTouchOnly: false,
        touchStartThreshold: 3,
        scroll: true,
        scrollSensitivity: 100,
        scrollSpeed: 20,
        bubbleScroll: true,
        forceAutoScrollFallback: true,
    };

    private isDragActive = false;
    private autoScrollRaf: number | null = null;
    private autoScrollSpeed = 0;
    private scrollTargetEl: HTMLElement | null = null;
    private lastTouchX = 0;
    private lastTouchY = 0;
    private rootStb: Sortable | null = null;
    private readonly folderStbMap = new Map<string, Sortable>();
    private hoverFolderId: string | null = null;
    private hoverFolderTimer: ReturnType<typeof setTimeout> | null = null;
    private scrollPos = 0;

    constructor(deps: ModuleSortableDeps) {
        this.deps = deps;
    }

    /** True while a drag gesture is in progress. 드래그 제스처가 진행 중이면 true입니다. */
    isDragging(): boolean {
        return this.isDragActive;
    }

    /** Stops auto-scroll and removes the move listeners. 자동 스크롤을 멈추고 이동 리스너를 제거합니다. */
    stopAutoScroll(): void {
        if (this.autoScrollRaf !== null) {
            cancelAnimationFrame(this.autoScrollRaf);
            this.autoScrollRaf = null;
        }
        this.autoScrollSpeed = 0;
        window.removeEventListener('pointermove', this.handlePointerMoveForScroll);
        window.removeEventListener('touchmove', this.handlePointerMoveForScroll);
    }

    /** Destroys the root sortable instance unless a drag is active. 드래그가 활성 상태가 아니면 루트 sortable 인스턴스를 파괴합니다. */
    destroyRootSortable(): void {
        if (this.isDragActive) return;
        if (this.rootStb) {
            try {
                this.rootStb.destroy();
            } catch {
                /* The instance may already be torn down. 인스턴스가 이미 파괴되었을 수 있습니다. */
            }
            this.rootStb = null;
        }
    }

    /** Destroys all sortable instances and hover timers unless a drag is active. 드래그가 활성 상태가 아니면 모든 sortable 인스턴스와 호버 타이머를 파괴합니다. */
    destroyAll(): void {
        this.clearFolderHover();
        if (this.isDragActive) return;
        this.destroyRootSortable();
        for (const stb of this.folderStbMap.values()) {
            try {
                stb.destroy();
            } catch {
                /* The instance may already be torn down. 인스턴스가 이미 파괴되었을 수 있습니다. */
            }
        }
        this.folderStbMap.clear();
    }

    /** Clears the pending folder hover-open timer. 대기 중인 폴더 호버 열기 타이머를 지웁니다. */
    private clearFolderHover(): void {
        if (this.hoverFolderTimer !== null) {
            clearTimeout(this.hoverFolderTimer);
            this.hoverFolderTimer = null;
        }
        this.hoverFolderId = null;
    }

    /**
     * SortableJS onMove hook: opens folders hovered long enough while dragging.
     * SortableJS onMove 훅: 드래그 중 일정 시간 이상 호버된 폴더를 엽니다.
     *
     * @param event - Sortable move event. Sortable 이동 이벤트입니다.
     * @returns False when the drag must be rejected. 드래그를 거부해야 하면 false입니다.
     */
    private checkFolderHover(event: Sortable.MoveEvent): boolean {
        if (event.related.className.indexOf('no-sort') !== -1) return false;
        const folderEl = event.related.closest('[data-folder-id]');
        if (!folderEl) {
            this.clearFolderHover();
            return true;
        }
        const folderId = folderEl.getAttribute('data-folder-id');
        if (!folderId || this.deps.getOpenFolders().has(folderId)) return true;
        if (this.hoverFolderId === folderId) return true;
        if (this.hoverFolderTimer !== null) clearTimeout(this.hoverFolderTimer);
        this.hoverFolderId = folderId;
        this.hoverFolderTimer = setTimeout(() => {
            if (this.hoverFolderId === folderId) {
                this.deps.openFolder(folderId);
            }
        }, 500);
        return true;
    }

    /** Scrolls the root container when the pointer is near its top/bottom edge. 포인터가 루트 컨테이너 상단/하단 가장자리 근처일 때 루트 컨테이너를 스크롤합니다. */
    private scrollRootContainer(): boolean {
        const ele = this.deps.getRootEle();
        if (!ele || ele.scrollHeight <= ele.clientHeight + 4) return false;
        const canScrollDown = this.autoScrollSpeed > 0 && ele.scrollTop + ele.clientHeight < ele.scrollHeight - 2;
        const canScrollUp = this.autoScrollSpeed < 0 && ele.scrollTop > 2;
        if (!canScrollDown && !canScrollUp) return false;
        ele.scrollTop += this.autoScrollSpeed;
        return true;
    }

    /** Re-dispatches a synthetic pointermove so SortableJS keeps tracking the drag. SortableJS가 드래그를 계속 추적하도록 합성 pointermove를 재전송합니다. */
    private dispatchSyntheticPointerMove(): void {
        try {
            const target = document.elementFromPoint(this.lastTouchX, this.lastTouchY);
            if (target) {
                target.dispatchEvent(new PointerEvent('pointermove', {
                    bubbles: true,
                    cancelable: true,
                    clientX: this.lastTouchX,
                    clientY: this.lastTouchY,
                }));
            }
        } catch {
            /* Synthetic pointer events are best-effort only. 합성 포인터 이벤트는 최선의 노력으로만 전달됩니다. */
        }
    }

    /** One auto-scroll animation frame tick. 자동 스크롤 애니메이션 프레임 한 틱입니다. */
    private autoScrollTick = (): void => {
        if (!this.isDragActive || this.autoScrollSpeed === 0) {
            this.autoScrollRaf = null;
            return;
        }

        const scrolled = this.scrollRootContainer();

        if (!scrolled) {
            if (!this.scrollTargetEl || !this.scrollTargetEl.isConnected) {
                this.scrollTargetEl = findScrollParent(this.deps.getRootEle());
            }
            if (this.scrollTargetEl) {
                this.scrollTargetEl.scrollTop += this.autoScrollSpeed;
            }
        }

        this.dispatchSyntheticPointerMove();

        this.autoScrollRaf = requestAnimationFrame(this.autoScrollTick);
    };

    /** Computes the scroll speed for the root container edges. 루트 컨테이너 가장자리의 스크롤 속도를 계산합니다. */
    private rootEdgeSpeed(clientY: number): number {
        const ele = this.deps.getRootEle();
        if (!ele || ele.scrollHeight <= ele.clientHeight + 4) return 0;
        const rect = ele.getBoundingClientRect();
        if (clientY > rect.bottom - 80 && clientY < rect.bottom + 60) {
            const ratio = Math.min(1, Math.max(0, (clientY - (rect.bottom - 80)) / 80));
            return Math.round(4 + ratio * 20);
        }
        if (clientY < rect.top + 80 && clientY > rect.top - 60) {
            const ratio = Math.min(1, Math.max(0, (rect.top + 80 - clientY) / 80));
            return -Math.round(4 + ratio * 20);
        }
        return 0;
    }

    /** Computes the scroll speed for the viewport edges. 뷰포트 가장자리의 스크롤 속도를 계산합니다. */
    private viewportEdgeSpeed(clientY: number, vh: number, threshold: number): number {
        if (clientY > vh - threshold) {
            const ratio = Math.min(1, Math.max(0, (clientY - (vh - threshold)) / threshold));
            return Math.round(4 + ratio * 20);
        }
        if (clientY < threshold) {
            const ratio = Math.min(1, Math.max(0, (threshold - clientY) / threshold));
            return -Math.round(4 + ratio * 20);
        }
        return 0;
    }

    /**
     * Pointer/touch move handler driving the drag auto-scroll.
     * 드래그 자동 스크롤을 구동하는 포인터/터치 이동 핸들러입니다.
     *
     * @param e - Pointer or touch move event. 포인터 또는 터치 이동 이벤트입니다.
     */
    private handlePointerMoveForScroll = (e: PointerEvent | TouchEvent): void => {
        if (!this.isDragActive) {
            this.stopAutoScroll();
            return;
        }

        let point: Touch | PointerEvent | null = null;
        if ('touches' in e) {
            if (e.touches.length > 0) point = e.touches[0];
        } else {
            point = e;
        }
        if (!point) return;

        this.lastTouchX = point.clientX;
        this.lastTouchY = point.clientY;

        const clientY = point.clientY;
        const vh = window.innerHeight;
        const threshold = 120;

        let speed = this.rootEdgeSpeed(clientY);
        if (speed === 0) {
            speed = this.viewportEdgeSpeed(clientY, vh, threshold);
        }

        this.autoScrollSpeed = speed;

        if (this.autoScrollSpeed !== 0 && this.autoScrollRaf === null) {
            this.autoScrollRaf = requestAnimationFrame(this.autoScrollTick);
        }
    };

    /** Starts auto-scroll listeners after a drag begins. 드래그 시작 후 자동 스크롤 리스너를 시작합니다. */
    private startAutoScroll(): void {
        this.stopAutoScroll();
        this.scrollTargetEl = findScrollParent(this.deps.getRootEle());
        window.addEventListener('pointermove', this.handlePointerMoveForScroll, { passive: true });
        window.addEventListener('touchmove', this.handlePointerMoveForScroll, { passive: true });
    }

    /** Marks the drag as started and begins auto-scroll. 드래그 시작을 알리고 자동 스크롤을 시작합니다. */
    private beginDrag(): void {
        this.isDragActive = true;
        this.startAutoScroll();
    }

    /** Persists the root-list order after an in-list drag. 목록 내 드래그 후 루트 목록 순서를 저장합니다. */
    private async handleSameListSort(fromEl: HTMLElement, oldIndex: number, newIndex: number): Promise<void> {
        if (fromEl === this.deps.getRootEle()) {
            await this.deps.onRootItemMoved(oldIndex, newIndex);
            return;
        }
        const folderId = fromEl.getAttribute('data-folder-container-id');
        if (!folderId) return;
        const folderModules = this.deps.getModules().filter((module) => module.folderId === folderId);
        const orderedIds = folderModules.map((module) => module.id);
        const removed = orderedIds.splice(oldIndex, 1);
        orderedIds.splice(newIndex, 0, ...removed);
        await this.deps.onFolderModulesReordered(folderId, orderedIds);
    }

    /** Persists a module move between the root list and folder lists. 루트 목록과 폴더 목록 간 모듈 이동을 저장합니다. */
    private async handleCrossListSort(itemEl: HTMLElement, toEl: HTMLElement, newIndex: number): Promise<void> {
        const moduleId = itemEl.getAttribute('data-module-id');
        if (itemEl.parentNode) {
            itemEl.remove();
        }
        if (!moduleId) return;

        if (toEl === this.deps.getRootEle()) {
            await this.deps.onModuleMoved(moduleId, undefined, newIndex);
            return;
        }
        const targetFolderId = toEl.getAttribute('data-folder-container-id');
        if (targetFolderId) {
            await this.deps.onModuleMoved(moduleId, targetFolderId, newIndex);
        }
    }

    /**
     * SortableJS onEnd hook: stores the new order after a drag finishes.
     * SortableJS onEnd 훅: 드래그 종료 후 새 순서를 저장합니다.
     *
     * @param event - Sortable end event. Sortable 종료 이벤트입니다.
     */
    private async handleSortEnd(event: Sortable.SortableEvent): Promise<void> {
        this.isDragActive = false;
        this.stopAutoScroll();
        this.clearFolderHover();

        const { from: fromEl, to: toEl, item: itemEl, oldIndex, newIndex } = event;

        if (oldIndex === undefined || newIndex === undefined) return;
        if (fromEl === toEl && oldIndex === newIndex) return;

        const rootEle = this.deps.getRootEle();
        this.scrollPos = rootEle?.scrollTop ?? 0;

        if (fromEl === toEl) {
            await this.handleSameListSort(fromEl, oldIndex, newIndex);
        } else {
            await this.handleCrossListSort(itemEl, toEl, newIndex);
        }
        this.deps.onSortFinished();
    }

    /** Shared SortableJS event handlers for both root and folder lists. 루트 및 폴더 목록 공용 SortableJS 이벤트 핸들러입니다. */
    private sharedHandlers() {
        return {
            onStart: () => this.beginDrag(),
            onMove: (event: Sortable.MoveEvent) => this.checkFolderHover(event),
            onEnd: (event: Sortable.SortableEvent) => {
                void this.handleSortEnd(event);
            },
        };
    }

    /**
     * Svelte action attaching a SortableJS instance to one folder container.
     * 폴더 컨테이너 하나에 SortableJS 인스턴스를 첨부하는 Svelte 액션입니다.
     *
     * @param node - Folder container element. 폴더 컨테이너 요소입니다.
     * @param folderId - Folder ID. 폴더 ID입니다.
     * @returns Action cleanup handle. 액션 정리 핸들입니다.
     */
    folderSortable(node: HTMLElement, folderId: string) {
        let stb: Sortable | null = null;
        let cancelled: boolean = false;

        void import('sortablejs').then(({ default: Sortable }) => {
            if (cancelled) return;
            const created = Sortable.create(node, {
                ...this.mergedOptions,
                handle: '.module-drag-handle',
                draggable: '.sortable-item',
                animation: 150,
                group: {
                    name: 'modules-group',
                    pull: true,
                    put: (to: Sortable, from: Sortable, dragEl: HTMLElement) => {
                        return dragEl.getAttribute('data-item-type') !== 'folder';
                    },
                },
                ...this.sharedHandlers(),
            });
            stb = created;
            this.folderStbMap.set(folderId, created);
        });

        return {
            destroy: () => {
                cancelled = true;
                if (stb) {
                    try {
                        stb.destroy();
                    } catch {
                        /* The instance may already be torn down. 인스턴스가 이미 파괴되었을 수 있습니다. */
                    }
                }
                this.folderStbMap.delete(folderId);
            }
        };
    }

    /**
     * Re-creates the root SortableJS instance after the DOM settles.
     * DOM이 안정된 후 루트 SortableJS 인스턴스를 다시 생성합니다.
     *
     * @param ele - Root list element. 루트 목록 요소입니다.
     * @param sortedVersion - Sort version captured when the effect ran. 이펙트 실행 시 캡처한 정렬 버전입니다.
     * @returns Effect cleanup function. 이펙트 정리 함수입니다.
     */
    refreshRootSortable(ele: HTMLDivElement, sortedVersion: number): () => void {
        let cancelled = false;
        const isCancelled = (): boolean => cancelled;

        void tick().then(async () => {
            if (isCancelled() || this.deps.isSearchActive() || this.isDragging()) return;
            this.destroyRootSortable();
            const { default: Sortable } = await import('sortablejs');
            if (isCancelled() || this.deps.isSearchActive() || this.isDragging() || sortedVersion !== this.deps.getSorted()) return;

            if (this.scrollPos > 0) {
                ele.scrollTop = this.scrollPos;
            }

            this.rootStb = Sortable.create(ele, {
                ...this.mergedOptions,
                handle: '.root-drag-handle',
                draggable: '.sortable-item',
                animation: 150,
                group: {
                    name: 'modules-group',
                    pull: (to: Sortable, from: Sortable, dragEl: HTMLElement) => {
                        if (dragEl.getAttribute('data-item-type') === 'folder') {
                            return to.el === ele;
                        }
                        return true;
                    },
                    put: () => true,
                },
                ...this.sharedHandlers(),
            });
        });

        return () => {
            cancelled = true;
            if (!this.isDragActive) this.destroyRootSortable();
        };
    }
}

/**
 * Creates the module list sortable controller.
 * 모듈 목록 sortable 컨트롤러를 생성합니다.
 *
 * @param deps - Host component callbacks and getters. 호스트 컴포넌트 콜백 및 게터입니다.
 * @returns The sortable controller. sortable 컨트롤러입니다.
 */
export function createModuleSortableController(deps: ModuleSortableDeps): ModuleSortableController {
    return new ModuleSortableController(deps);
}