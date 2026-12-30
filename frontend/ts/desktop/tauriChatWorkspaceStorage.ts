import { z } from "zod";
import type { ChatTabsSnapshot } from "../chat/chatTabs.svelte";
import type {
  ChatWorkspaceSnapshot,
  ChatWorkspaceWindowState,
} from "../chat/chatWorkspace";
import {
  parseChatTabGroupList,
  parseChatTabList,
} from "./tauriChatTabParsing";

/**
 * Reads and parses JSON from localStorage, returning null when absent.
 * localStorage에서 JSON을 읽어 파싱하고 없으면 null을 반환함.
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
 * 값을 직렬화해 localStorage에 저장하고 실패 시 경고를 출력함.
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
 * localStorage에서 키를 제거하고 실패는 무시함.
 */
export function removeStorage(key: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

const WorkspaceBoundsSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

const RawTabsSnapshotSchema = z.strictObject({
  tabs: z.unknown().optional(),
  groups: z.unknown().optional(),
  focusedGroupId: z.string(),
});

const RawWorkspaceWindowStateSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(["main", "auxiliary"]),
  tabs: z.unknown().optional(),
  bounds: z.unknown().optional(),
});

const RawWorkspaceSnapshotSchema = z.strictObject({
  version: z.literal(1),
  windows: z.array(z.unknown()),
});

/**
 * Parses a persisted chat tabs snapshot from stored JSON.
 * 저장된 JSON에서 지속된 채팅 탭 스냅샷을 파싱함.
 */
export function parseStoredTabsSnapshot(
  value: unknown,
): ChatTabsSnapshot | null {
  const parsed = RawTabsSnapshotSchema.safeParse(value);
  if (!parsed.success) return null;
  const tabs = parseChatTabList(parsed.data.tabs);
  const groups = parseChatTabGroupList(parsed.data.groups);
  if (!tabs || !groups) return null;
  return { tabs, groups, focusedGroupId: parsed.data.focusedGroupId };
}

/**
 * Parses one persisted workspace window state entry.
 * 지속된 워크스페이스 창 상태 항목 하나를 파싱함.
 */
function parseWorkspaceWindowState(
  value: unknown,
): ChatWorkspaceWindowState | null {
  const parsed = RawWorkspaceWindowStateSchema.safeParse(value);
  if (!parsed.success) return null;
  const tabs = parseStoredTabsSnapshot(parsed.data.tabs);
  if (!tabs) return null;
  const state: ChatWorkspaceWindowState = {
    id: parsed.data.id,
    kind: parsed.data.kind,
    tabs,
  };
  const bounds = WorkspaceBoundsSchema.safeParse(parsed.data.bounds);
  if (bounds.success) state.bounds = bounds.data;
  return state;
}

/**
 * Parses a persisted workspace snapshot from stored JSON.
 * 저장된 JSON에서 지속된 워크스페이스 스냅샷을 파싱함.
 */
export function parseStoredWorkspaceSnapshot(
  value: unknown,
): ChatWorkspaceSnapshot | null {
  const parsed = RawWorkspaceSnapshotSchema.safeParse(value);
  if (!parsed.success) return null;
  const windows: ChatWorkspaceWindowState[] = [];
  for (const item of parsed.data.windows) {
    const state = parseWorkspaceWindowState(item);
    if (!state) return null;
    windows.push(state);
  }
  return { version: 1, windows };
}
