import { z } from "zod";
import type { ChatTab } from "../chat/chatTabs.svelte";
import {
  createTransferId,
  getCurrentChatWorkspaceWindowId,
} from "./tauriChatWindowGeometry";
import { parseChatTab } from "./tauriChatTabParsing";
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

const RawDragPayloadSchema = z.strictObject({
  sourceWindowId: z.string().min(1),
  sourceWindowLabel: z.string().min(1),
  transferId: z.string().min(1),
  tab: z.unknown(),
});

const RawStoredActiveDragSchema = z.strictObject({
  payload: z.unknown().optional(),
  startedAt: z.unknown().optional(),
});

/**
 * Clones a chat tab with its own copied file input array.
 * 파일 입력 배열을 복사해 채팅 탭을 복제함.
 */
export function cloneTab(tab: ChatTab): ChatTab {
  return { ...tab, fileInput: [...tab.fileInput] };
}

/**
 * Parses an unknown value into a TauriChatDragPayload.
 * 알 수 없는 값을 TauriChatDragPayload로 파싱함.
 */
export function parseDragPayload(
  value: unknown,
): TauriChatDragPayload | null {
  const parsed = RawDragPayloadSchema.safeParse(value);
  if (!parsed.success) return null;
  const tab = parseChatTab(parsed.data.tab);
  if (!tab) return null;
  return {
    sourceWindowId: parsed.data.sourceWindowId,
    sourceWindowLabel: parsed.data.sourceWindowLabel,
    transferId: parsed.data.transferId,
    tab,
  };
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
 * 저장된 활성 드래그 페이로드와 시작 시각을 읽음.
 */
function readStoredActiveDrag(): {
  payload: TauriChatDragPayload | null;
  startedAt: unknown;
} {
  const stored = readStoredJson(ACTIVE_DRAG_STORAGE_KEY);
  const parsed = RawStoredActiveDragSchema.safeParse(stored);
  if (!parsed.success) {
    return { payload: null, startedAt: undefined };
  }
  return {
    payload: parseDragPayload(parsed.data.payload),
    startedAt: parsed.data.startedAt,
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
