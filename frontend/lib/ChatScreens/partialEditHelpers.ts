import * as m from "src/paraglide/messages";
import type {
    RangeResult,
    RangeResultWithContext,
} from 'src/ts/parser/partialEdit';

/** Mode of the partial edit match flow. 부분 편집 매칭 흐름의 모드입니다. */
export type MatchingMode = 'edit' | 'delete' | null;

/** Source of the edited text. 편집 텍스트의 소스입니다. */
export type PartialEditTarget = 'original' | 'translation';

/** Unified matching state: tracks both edit and delete operations. 통합 매칭 상태: 편집 및 삭제 작업을 모두 추적합니다. */
export type MatchingState = {
    mode: MatchingMode;
    targetElement: HTMLElement | null;
    originalHTML: string;
    foundMatches: RangeResultWithContext[];
    selectedRange: RangeResult | null;
    sourceType: PartialEditTarget;
    sourceData: string;
    translationKey: string | null;
};

/**
 * Creates the initial unified matching state for the given message source.
 *
 * 주어진 메시지 소스에 대한 초기 통합 매칭 상태를 만듭니다.
 *
 * @param sourceData - Message source text. 메시지 소스 텍스트입니다.
 * @returns A fresh matching state. 새로운 매칭 상태입니다.
 */
export function createMatchingState(sourceData: string): MatchingState {
    return {
        mode: null,
        targetElement: null,
        originalHTML: '',
        foundMatches: [],
        selectedRange: null,
        sourceType: 'original',
        sourceData,
        translationKey: null,
    };
}

/**
 * Picks the matcher options for the given mode: block edits snap to the
 * selection while deletes extend to the end of the line.
 *
 * 모드별 매처 옵션을 고릅니다: 블록 편집은 선택에 스냅하고, 삭제는 행 끝까지
 * 확장합니다.
 *
 * @param mode - Edit or delete mode. 편집 또는 삭제 모드입니다.
 * @returns Options for the range finders. 범위 검색기에 넘길 옵션입니다.
 */
export function matchingOptionsFor(mode: MatchingMode) {
    return mode === 'edit'
        ? { extendToEOL: false, snapStartToPrevEOL: false }
        : { extendToEOL: true, snapStartToPrevEOL: true };
}

/**
 * Creates the edit/delete button pair wrapper used for block and drag
 * editing.
 *
 * 블록 및 드래그 편집에 사용되는 편집/삭제 버튼 쌍 래퍼를 만듭니다.
 *
 * @param className - Wrapper class name. 래퍼 클래스 이름입니다.
 * @param onEdit - Edit click handler. 편집 클릭 핸들러입니다.
 * @param onDelete - Delete click handler. 삭제 클릭 핸들러입니다.
 * @param onMouseLeave - Optional mouseleave handler. 선택적 mouseleave 핸들러입니다.
 * @returns The wrapper element. 래퍼 요소입니다.
 */
export function createButton(
    className: string,
    onEdit: () => void,
    onDelete: () => void,
    onMouseLeave?: (e: MouseEvent) => void,
): HTMLDivElement {
    const wrapper = document.createElement('div');
    wrapper.className = className;
    wrapper.innerHTML = `
        <button type="button" class="partial-edit-btn partial-edit-btn-edit">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
                <path d="m15 5 4 4"/>
            </svg>
        </button>
        <button type="button" class="partial-edit-btn partial-edit-btn-delete">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 6h18"/>
                <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>
                <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
                <line x1="10" y1="11" x2="10" y2="17"/>
                <line x1="14" y1="11" x2="14" y2="17"/>
            </svg>
        </button>
    `;

    const editBtn = wrapper.querySelector('.partial-edit-btn-edit');
    editBtn?.setAttribute('title', m.partialEdit_editButtonTooltip());
    editBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        onEdit();
    });

    const deleteBtn = wrapper.querySelector('.partial-edit-btn-delete');
    deleteBtn?.setAttribute('title', m.partialEdit_deleteButtonTooltip());
    deleteBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        onDelete();
    });

    if (onMouseLeave) {
        wrapper.addEventListener('mouseleave', onMouseLeave);
    }

    return wrapper;
}

/**
 * Checks whether an element has text content outside of buttons.
 *
 * 버튼 외쪽에 텍스트 내용이 있는지 확인합니다.
 *
 * @param el - Element to inspect. 검사할 요소입니다.
 * @returns Whether non-empty text remains. 비어 있지 않은 텍스트가 남으면 true입니다.
 */
export function hasTextContent(el: HTMLElement): boolean {
    const cloned = el.cloneNode(true);
    if (!(cloned instanceof HTMLElement)) return false;
    cloned.querySelectorAll('button').forEach((btn) => btn.remove());
    return !!cloned.textContent.trim();
}

/**
 * Checks whether the mouse is inside the extended button zone above a
 * block.
 *
 * 마우스가 블록 위의 확장된 버튼 영역 안에 있는지 확인합니다.
 *
 * @param mouseX - Pointer X coordinate. 포인터 X 좌표입니다.
 * @param mouseY - Pointer Y coordinate. 포인터 Y 좌표입니다.
 * @param block - Block element. 블록 요소입니다.
 * @returns Whether the pointer is in the zone. 포인터가 영역 안에 있으면 true입니다.
 */
export function isMouseInButtonZone(mouseX: number, mouseY: number, block: HTMLElement): boolean {
    const rect = block.getBoundingClientRect();
    const buttonHeight = 32;
    const gap = 4;
    const extendedTop = rect.top - buttonHeight - gap - 8;

    return mouseX >= rect.left && mouseX <= rect.right &&
           mouseY >= extendedTop && mouseY < rect.top;
}