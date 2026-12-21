/** Keyboard action resolved for the asset manager modal. 자산 관리자 모달에 대해 해석된 키보드 동작입니다. */
export type AssetManagerKeyAction =
  | "escape"
  | "select-all"
  | "delete"
  | "inspector-prev"
  | "inspector-next"
  | null;

/** Selection context used to resolve modal keyboard actions. 모달 키보드 동작을 해석하는 선택 컨텍스트입니다. */
export interface AssetManagerKeyContext {
  hasSelection: boolean;
  hasInspecting: boolean;
}

/** Action callbacks used to execute a resolved modal keyboard action. 해석된 모달 키보드 동작을 실행하는 콜백입니다. */
export interface AssetManagerKeyHandlers {
  onEscape: () => void;
  onSelectAll: () => void;
  onDelete: () => void;
  onInspectorPrev: () => void;
  onInspectorNext: () => void;
}

/**
 * Checks whether an event target is an editable text control.
 * 이벤트 대상이 편집 가능한 텍스트 컨트롤인지 확인합니다.
 *
 * @param target - Event target to inspect. 확인할 이벤트 대상입니다.
 * @returns Whether the target is a text input control. 텍스트 입력 컨트롤 여부입니다.
 */
export function isTextInputEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest("input, textarea, select, [contenteditable='true']"),
  );
}

/**
 * Checks whether a keyboard event is the select-all shortcut.
 * 키보드 이벤트가 전체 선택 단축키인지 확인합니다.
 *
 * @param event - Keyboard event to check. 확인할 키보드 이벤트입니다.
 * @returns Whether the select-all shortcut was pressed. 전체 선택 단축키 입력 여부입니다.
 */
function isSelectAllShortcut(event: KeyboardEvent): boolean {
  if (!event.ctrlKey && !event.metaKey) return false;
  return event.key.toLowerCase() === "a";
}

/**
 * Resolves arrow-key navigation while the inspector is open.
 * 검사기가 열려 있을 때 화살표 키 탐색을 해석합니다.
 *
 * @param event - Keyboard event to resolve. 해석할 키보드 이벤트입니다.
 * @param hasInspecting - Whether an asset is inspected. 자산 검사 중 여부입니다.
 * @returns Inspector navigation action or null. 검사기 탐색 동작 또는 null입니다.
 */
function resolveInspectorNavigation(
  event: KeyboardEvent,
  hasInspecting: boolean,
): AssetManagerKeyAction {
  if (!hasInspecting) return null;
  if (event.key === "ArrowLeft") return "inspector-prev";
  if (event.key === "ArrowRight") return "inspector-next";
  return null;
}

/**
 * Resolves a keyboard event into one asset manager modal action.
 * 키보드 이벤트를 하나의 자산 관리자 모달 동작으로 해석합니다.
 *
 * @param event - Keyboard event to resolve. 해석할 키보드 이벤트입니다.
 * @param context - Current selection and inspector state. 현재 선택 및 검사기 상태입니다.
 * @returns Resolved action, or null when unhandled. 해석된 동작 또는 처리되지 않으면 null입니다.
 */
export function resolveAssetManagerKeyAction(
  event: KeyboardEvent,
  context: AssetManagerKeyContext,
): AssetManagerKeyAction {
  if (event.key === "Escape") return "escape";
  if (isTextInputEventTarget(event.target)) return null;
  if (isSelectAllShortcut(event)) return "select-all";
  if (context.hasSelection && (event.key === "Delete" || event.key === "Backspace")) {
    return "delete";
  }
  return resolveInspectorNavigation(event, context.hasInspecting);
}

/**
 * Resolves and dispatches a keyboard event to modal action callbacks.
 * 키보드 이벤트를 해석하고 모달 동작 콜백으로 전달합니다.
 *
 * @param event - Keyboard event to dispatch. 전달할 키보드 이벤트입니다.
 * @param context - Current selection and inspector state. 현재 선택 및 검사기 상태입니다.
 * @param handlers - Action callbacks. 동작 콜백입니다.
 */
export function dispatchAssetManagerKeyAction(
  event: KeyboardEvent,
  context: AssetManagerKeyContext,
  handlers: AssetManagerKeyHandlers,
): void {
  const action = resolveAssetManagerKeyAction(event, context);
  if (action === "escape") {
    handlers.onEscape();
    return;
  }
  if (action === "select-all") {
    event.preventDefault();
    handlers.onSelectAll();
    return;
  }
  if (action === "delete") {
    event.preventDefault();
    handlers.onDelete();
    return;
  }
  if (action === "inspector-prev") handlers.onInspectorPrev();
  if (action === "inspector-next") handlers.onInspectorNext();
}
