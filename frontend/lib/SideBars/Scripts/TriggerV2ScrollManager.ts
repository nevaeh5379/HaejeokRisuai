interface ScrollPosition {
    menu0: number;
    trigger: number;
}

interface ScrollManagerAccessors {
    getMenuMode: () => number;
    getMenu0Container: () => HTMLDivElement | null;
    getTriggerScrollRef: () => HTMLDivElement | null;
}

/**
 * Manages saved scroll positions and drag auto-scroll for the Trigger V2 list.
 * Trigger V2 목록의 스크롤 위치 저장과 드래그 자동 스크롤을 관리합니다.
 */
export class TriggerV2ScrollManager {
    private mode0ScrollPosition: ScrollPosition = { menu0: 0, trigger: 0 };
    private otherModeScrollPositions = new Map<number, ScrollPosition>([
        [1, { menu0: 0, trigger: 0 }],
        [2, { menu0: 0, trigger: 0 }],
        [3, { menu0: 0, trigger: 0 }],
    ]);
    private autoScrollInterval: number | null = null;
    private scrollSpeed = 8;
    private scrollThreshold = 50;

    /**
     * Creates a scroll manager bound to component-owned DOM elements.
     * 컴포넌트가 소유한 DOM 요소에 연결된 스크롤 관리자를 생성합니다.
     *
     * @param accessors - Getters for the current menu mode and scroll containers. / 현재 메뉴 모드와 스크롤 컨테이너를 반환하는 접근자입니다.
     */
    constructor(private readonly accessors: ScrollManagerAccessors) {}

    /**
     * Saves the scroll positions used in mode 0.
     * 모드 0에서 사용하는 스크롤 위치를 저장합니다.
     */
    saveMode0ScrollPositions(): void {
        try {
            const menu0Container = this.accessors.getMenu0Container();
            const triggerScrollRef = this.accessors.getTriggerScrollRef();
            if (menu0Container) {
                this.mode0ScrollPosition.menu0 = menu0Container.scrollTop;
            }
            if (triggerScrollRef) {
                this.mode0ScrollPosition.trigger = triggerScrollRef.scrollTop;
            }
        } catch (error) {
            console.warn("Failed to save mode0 scroll positions:", error);
        }
    }

    /**
     * Restores the scroll positions used in mode 0.
     * 모드 0에서 사용하는 스크롤 위치를 복원합니다.
     */
    restoreMode0ScrollPositions(): void {
        try {
            setTimeout(() => {
                const menu0Container = this.accessors.getMenu0Container();
                const triggerScrollRef = this.accessors.getTriggerScrollRef();
                if (menu0Container) {
                    menu0Container.scrollTop = this.mode0ScrollPosition.menu0;
                }
                if (triggerScrollRef) {
                    triggerScrollRef.scrollTop = this.mode0ScrollPosition.trigger;
                }
            }, 10);
        } catch (error) {
            console.warn("Failed to restore mode0 scroll positions:", error);
        }
    }

    /**
     * Saves the scroll positions for a non-zero menu mode.
     * 0이 아닌 메뉴 모드의 스크롤 위치를 저장합니다.
     *
     * @param mode - Menu mode whose scroll positions are saved. / 스크롤 위치를 저장할 메뉴 모드입니다.
     */
    saveOtherModeScrollPositions(mode: number): void {
        try {
            if (mode === 0) return;
            const positions = this.getOtherModePositions(mode);
            const menu0Container = this.accessors.getMenu0Container();
            const triggerScrollRef = this.accessors.getTriggerScrollRef();
            if (menu0Container) {
                positions.menu0 = menu0Container.scrollTop;
            }
            if (triggerScrollRef) {
                positions.trigger = triggerScrollRef.scrollTop;
            }
            this.otherModeScrollPositions.set(mode, positions);
        } catch (error) {
            console.warn("Failed to save other mode scroll positions:", error);
        }
    }

    /**
     * Restores the scroll positions for a non-zero menu mode.
     * 0이 아닌 메뉴 모드의 스크롤 위치를 복원합니다.
     *
     * @param mode - Menu mode whose scroll positions are restored. / 스크롤 위치를 복원할 메뉴 모드입니다.
     */
    restoreOtherModeScrollPositions(mode: number): void {
        try {
            if (mode === 0) return;
            const positions = this.getOtherModePositions(mode);
            setTimeout(() => {
                const menu0Container = this.accessors.getMenu0Container();
                const triggerScrollRef = this.accessors.getTriggerScrollRef();
                if (menu0Container) {
                    menu0Container.scrollTop = positions.menu0;
                }
                if (triggerScrollRef) {
                    triggerScrollRef.scrollTop = positions.trigger;
                }
            }, 10);
        } catch (error) {
            console.warn("Failed to restore other mode scroll positions:", error);
        }
    }

    /**
     * Resets the effect container scroll position when returning to mode 0.
     * 모드 0으로 돌아갈 때 이펙트 컨테이너의 스크롤 위치를 초기화합니다.
     */
    resetEffectScrollInMode0(): void {
        try {
            const menu0Container = this.accessors.getMenu0Container();
            if (menu0Container) {
                menu0Container.scrollTop = 0;
                this.mode0ScrollPosition.menu0 = 0;
            }
        } catch (error) {
            console.warn("Failed to reset effect scroll in mode0:", error);
        }
    }

    /**
     * Records the trigger list scroll position for the current menu mode.
     * 현재 메뉴 모드에 대한 트리거 목록 스크롤 위치를 기록합니다.
     */
    handleTriggerScroll(): void {
        try {
            const triggerScrollRef = this.accessors.getTriggerScrollRef();
            if (!triggerScrollRef) return;
            const mode = this.accessors.getMenuMode();
            if (mode === 0) {
                this.mode0ScrollPosition.trigger = triggerScrollRef.scrollTop;
                return;
            }
            const positions = this.getOtherModePositions(mode);
            positions.trigger = triggerScrollRef.scrollTop;
            this.otherModeScrollPositions.set(mode, positions);
        } catch (error) {
            console.warn("Failed to handle trigger scroll:", error);
        }
    }

    /**
     * Records the effect container scroll position for the current menu mode.
     * 현재 메뉴 모드에 대한 이펙트 컨테이너 스크롤 위치를 기록합니다.
     */
    handleMenu0Scroll(): void {
        try {
            const menu0Container = this.accessors.getMenu0Container();
            if (!menu0Container) return;
            const mode = this.accessors.getMenuMode();
            if (mode === 0) {
                this.mode0ScrollPosition.menu0 = menu0Container.scrollTop;
                return;
            }
            const positions = this.getOtherModePositions(mode);
            positions.menu0 = menu0Container.scrollTop;
            this.otherModeScrollPositions.set(mode, positions);
        } catch (error) {
            console.warn("Failed to handle menu0 scroll:", error);
        }
    }

    /**
     * Stops any active drag auto-scroll interval.
     * 실행 중인 드래그 자동 스크롤 인터벌을 중지합니다.
     */
    stopAutoScroll(): void {
        if (this.autoScrollInterval !== null) {
            window.clearInterval(this.autoScrollInterval);
            this.autoScrollInterval = null;
        }
    }

    /**
     * Starts auto-scrolling a container in the requested direction during drag operations.
     * 드래그 중 지정한 방향으로 컨테이너를 자동 스크롤합니다.
     *
     * @param container - Scrollable container element. / 스크롤 가능한 컨테이너 요소입니다.
     * @param direction - Scroll direction. / 스크롤 방향입니다.
     * @param speed - Optional override for the scroll speed in pixels. / 픽셀 단위 스크롤 속도의 선택적 재정의 값입니다.
     */
    startAutoScroll(container: HTMLElement, direction: "up" | "down", speed?: number): void {
        this.stopAutoScroll();
        const scrollSpeed = speed || this.scrollSpeed;
        this.autoScrollInterval = window.setInterval(() => {
            const scrollAmount = direction === "up" ? -scrollSpeed : scrollSpeed;
            container.scrollBy(0, scrollAmount);
            const reachedEdge =
                (direction === "up" && container.scrollTop <= 0) ||
                (direction === "down" &&
                    container.scrollTop >= container.scrollHeight - container.clientHeight);
            if (reachedEdge) {
                this.stopAutoScroll();
            }
        }, 16);
    }

    /**
     * Determines whether the pointer is inside the auto-scroll edge zone of a container.
     * 포인터가 컨테이너의 자동 스크롤 가장자리 영역 안에 있는지 판별합니다.
     *
     * @param mouseY - Current pointer Y coordinate. / 현재 포인터 Y 좌표입니다.
     * @param containerRect - Bounding rectangle of the scroll container. / 스크롤 컨테이너의 경계 사각형입니다.
     * @returns Scroll direction or null when outside the edge zones. / 가장자리 영역 밖이면 null을, 아니면 스크롤 방향을 반환합니다.
     */
    checkAutoScrollZone(mouseY: number, containerRect: DOMRect): "up" | "down" | null {
        const topZone = containerRect.top + this.scrollThreshold;
        const bottomZone = containerRect.bottom - this.scrollThreshold;
        if (mouseY < topZone) {
            return "up";
        }
        if (mouseY > bottomZone) {
            return "down";
        }
        return null;
    }

    /**
     * Gets or initializes stored scroll positions for a menu mode.
     * 메뉴 모드에 저장된 스크롤 위치를 가져오거나 초기화합니다.
     *
     * @param mode - Menu mode key. / 메뉴 모드 키입니다.
     * @returns Mutable scroll position record. / 변경 가능한 스크롤 위치 레코드입니다.
     */
    private getOtherModePositions(mode: number): ScrollPosition {
        const existing = this.otherModeScrollPositions.get(mode);
        if (existing) {
            return existing;
        }
        const created = { menu0: 0, trigger: 0 };
        this.otherModeScrollPositions.set(mode, created);
        return created;
    }
}

/**
 * Creates a Trigger V2 scroll manager.
 * Trigger V2 스크롤 관리자를 생성합니다.
 *
 * @param accessors - Getters for the current menu mode and scroll containers. / 현재 메뉴 모드와 스크롤 컨테이너를 반환하는 접근자입니다.
 * @returns A configured scroll manager instance. / 구성된 스크롤 관리자 인스턴스입니다.
 */
export function createTriggerV2ScrollManager(accessors: ScrollManagerAccessors): TriggerV2ScrollManager {
    return new TriggerV2ScrollManager(accessors);
}
