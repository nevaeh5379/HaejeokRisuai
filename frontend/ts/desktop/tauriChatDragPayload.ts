import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type { ChatTab } from "../chat/chatTabs.svelte";
import {
  createTransferId,
  getCurrentChatWorkspaceWindowId,
} from "./tauriChatWindowGeometry";
import { parseChatTab, requiredText } from "./tauriChatTabParsing";
import {
  readStoredJson,
  removeStorage,
  writeStorage,
} from "./tauriChatWorkspaceStorage";

export interface TauriChatDragPayload {
  sourceWindowId: string;
  sourceWindowLabel: string;
  transferId: string;
  tab: ChatTab;
}

interface StoredTauriChatDragPayload {
  payload: TauriChatDragPayload;
  startedAt: number;
}

const ACTIVE_DRAG_STORAGE_KEY = "risu:chat-workspace-active-drag";
const ACTIVE_DRAG_MAX_AGE_MS = 30_000;

/**
 * Clones a chat tab with its own copied file input array.
 * 파일 입력 배열을 복사한 채팅 탭을 복제합니다.
 */
export function cloneTab(tab: ChatTab): ChatTab {
  return { ...tab, fileInput: [...tab.fileInput] };
}

/**
 * Parses an unknown value into a TauriChatDragPayload.
 * 알 수 없는 값을 TauriChatDragPayload로 파싱합니다.
 */
export function parseDragPayload(
  value: unknown,
): TauriChatDragPayload | null {
  if (!value || typeof value !== "object") return null;
  const sourceWindowId = requiredText(value, "sourceWindowId");
  const sourceWindowLabel = requiredText(value, "sourceWindowLabel");
  const transferId = requiredText(value, "transferId");
  const tab = parseChatTab(objectProperty(value, "tab"));
  if (!sourceWindowId || !sourceWindowLabel || !transferId) return null;
  if (!tab) return null;
  return { sourceWindowId, sourceWindowLabel, transferId, tab };
}

export function createTauriChatDragPayload(
  tab: ChatTab,
  sourceWindowId = getCurrentChatWorkspaceWindowId(),
): TauriChatDragPayload {
  return {
    sourceWindowId,
    sourceWindowLabel: sourceWindowId,
    transferId: createTransferId(),
    tab: cloneTab(tab),
  };
}

export function serializeTauriChatDragPayload(
  payload: TauriChatDragPayload,
): string {
  return JSON.stringify(payload);
}

export function parseTauriChatDragPayload(
  value: string,
): TauriChatDragPayload | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return parseDragPayload(parsed);
  } catch {
    return null;
  }
}

export function publishActiveTauriChatDragPayload(
  payload: TauriChatDragPayload,
  startedAt = Date.now(),
): void {
  if (!parseDragPayload(payload)) return;
  writeStorage(ACTIVE_DRAG_STORAGE_KEY, {
    payload,
    startedAt,
  } satisfies StoredTauriChatDragPayload);
}

/**
 * Reads the stored active-drag payload and its started timestamp.
 * 저장된 활성 드래그 페이로드와 시작 시각을 읽습니다.
 */
function readStoredActiveDrag(): {
  payload: TauriChatDragPayload | null;
  startedAt: unknown;
} {
  const stored = readStoredJson(ACTIVE_DRAG_STORAGE_KEY);
  if (!stored || typeof stored !== "object") {
    return { payload: null, startedAt: undefined };
  }
  return {
    payload: parseDragPayload(objectProperty(stored, "payload")),
    startedAt: objectProperty(stored, "startedAt"),
  };
}

export function getActiveTauriChatDragPayload(
  now = Date.now(),
): TauriChatDragPayload | null {
  const stored = readStoredActiveDrag();
  const startedAt = stored.startedAt;
  if (
    !stored.payload ||
    typeof startedAt !== "number" ||
    !Number.isFinite(startedAt)
  ) {
    removeStorage(ACTIVE_DRAG_STORAGE_KEY);
    return null;
  }
  if (now - startedAt > ACTIVE_DRAG_MAX_AGE_MS || now < startedAt) {
    removeStorage(ACTIVE_DRAG_STORAGE_KEY);
    return null;
  }
  return { ...stored.payload, tab: cloneTab(stored.payload.tab) };
}

export function clearActiveTauriChatDragPayload(transferId?: string): void {
  if (!transferId) {
    removeStorage(ACTIVE_DRAG_STORAGE_KEY);
    return;
  }
  const active = getActiveTauriChatDragPayload();
  if (active?.transferId === transferId) removeStorage(ACTIVE_DRAG_STORAGE_KEY);
}
