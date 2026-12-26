import { isMacOS } from "../core/platform";

/**
 * Resolves whether the primary hotkey modifier key (Cmd on macOS unless legacy Ctrl mode is active,
 * otherwise Ctrl) is pressed on a keyboard or drag event.
 * 키보드 또는 드래그 이벤트에서 주 단축키 보조키(macOS에서는 레거시 Ctrl 모드가 아니면 Cmd,
 * 그 외에는 Ctrl)가 눌렸는지 판별합니다.
 *
 * @param ev - Keyboard or drag event. 키보드 또는 드래그 이벤트.
 * @param useLegacyMacOSCtrlHotkeys - Whether to keep Ctrl on macOS. macOS에서 Ctrl을 유지할지 여부.
 * @returns `true` if the effective primary modifier is active. 유효 주 보조키가 눌려 있으면 `true`.
 */
export function isPrimaryModifierPressed(
  ev: Pick<KeyboardEvent, "ctrlKey" | "metaKey">,
  useLegacyMacOSCtrlHotkeys = false,
): boolean {
  if (isMacOS() && !useLegacyMacOSCtrlHotkeys) {
    return ev.metaKey && !ev.ctrlKey;
  }
  return ev.ctrlKey && !ev.metaKey;
}

/**
 * Returns the user-facing display label for the primary hotkey modifier.
 * 주 단축키 보조키의 사용자 표시용 라벨을 반환합니다.
 *
 * @param useLegacyMacOSCtrlHotkeys - Whether to keep Ctrl on macOS. macOS에서 Ctrl을 유지할지 여부.
 * @returns `"⌘"` on macOS (default) or `"Ctrl"`. macOS 기본값은 `"⌘"`, 그 외에는 `"Ctrl"`.
 */
export function getPrimaryModifierLabel(
  useLegacyMacOSCtrlHotkeys = false,
): string {
  return isMacOS() && !useLegacyMacOSCtrlHotkeys ? "⌘" : "Ctrl";
}
