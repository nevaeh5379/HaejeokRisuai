import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type { ChatTabsSnapshot } from "../chat/chatTabs.svelte";
import type {
  ChatWorkspaceBounds,
  ChatWorkspaceSnapshot,
  ChatWorkspaceWindowState,
} from "../chat/chatWorkspace";
import {
  parseChatTabGroupList,
  parseChatTabList,
} from "./tauriChatTabParsing";

/**
 * Reads and parses JSON from localStorage, returning null when absent.
 * localStorage에서 JSON을 읽어 파싱하며, 없으면 null을 반환합니다.
 */
export function readStoredJson(key: string): unknown {
  if (typeof localStorage === "undefined") return null;
  try {
    const value = localStorage.getItem(key);
    if (!value) return null;
    const parsed: unknown = JSON.parse(value);
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Serializes a value into localStorage, warning on persistence failure.
 * 값을 직렬화하여 localStorage에 저장하며, 실패 시 경고를 출력합니다.
 */
export function writeStorage(key: string, value: unknown): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn(
      "[TauriChatWorkspace] Failed to persist workspace state",
      error,
    );
  }
}

/**
 * Removes a key from localStorage, ignoring failures.
 * localStorage에서 키를 제거하며, 실패는 무시합니다.
 */
export function removeStorage(key: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/**
 * Parses stored bounds values into a ChatWorkspaceBounds.
 * 저장된 bounds 값을 ChatWorkspaceBounds로 파싱합니다.
 */
function parseBounds(value: object): ChatWorkspaceBounds | null {
  const x = objectProperty(value, "x");
  const y = objectProperty(value, "y");
  const width = objectProperty(value, "width");
  const height = objectProperty(value, "height");
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number"
  ) {
    return null;
  }
  return { x, y, width, height };
}

/**
 * Parses a persisted chat tabs snapshot from stored JSON.
 * 저장된 JSON에서 지속된 채팅 탭 스냅샷을 파싱합니다.
 */
export function parseStoredTabsSnapshot(
  value: unknown,
): ChatTabsSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const tabs = parseChatTabList(objectProperty(value, "tabs"));
  const groups = parseChatTabGroupList(objectProperty(value, "groups"));
  const focusedGroupId = objectProperty(value, "focusedGroupId");
  if (!tabs || !groups || typeof focusedGroupId !== "string") return null;
  return { tabs, groups, focusedGroupId };
}

/**
 * Parses one persisted workspace window state entry.
 * 지속된 워크스페이스 창 상태 항목 하나를 파싱합니다.
 */
function parseWorkspaceWindowState(
  value: unknown,
): ChatWorkspaceWindowState | null {
  if (!value || typeof value !== "object") return null;
  const id = objectProperty(value, "id");
  const kind = objectProperty(value, "kind");
  if (typeof id !== "string") return null;
  if (kind !== "main" && kind !== "auxiliary") return null;
  const tabs = parseStoredTabsSnapshot(objectProperty(value, "tabs"));
  if (!tabs) return null;
  const state: ChatWorkspaceWindowState = { id, kind, tabs };
  const boundsValue = objectProperty(value, "bounds");
  if (boundsValue && typeof boundsValue === "object") {
    const bounds = parseBounds(boundsValue);
    if (bounds) state.bounds = bounds;
  }
  return state;
}

/**
 * Parses a persisted workspace snapshot from stored JSON.
 * 저장된 JSON에서 지속된 워크스페이스 스냅샷을 파싱합니다.
 */
export function parseStoredWorkspaceSnapshot(
  value: unknown,
): ChatWorkspaceSnapshot | null {
  if (!value || typeof value !== "object") return null;
  if (objectProperty(value, "version") !== 1) return null;
  const windowsValue = objectProperty(value, "windows");
  if (!Array.isArray(windowsValue)) return null;
  const windows: ChatWorkspaceWindowState[] = [];
  for (const item of windowsValue) {
    const state = parseWorkspaceWindowState(item);
    if (!state) return null;
    windows.push(state);
  }
  return { version: 1, windows };
}
