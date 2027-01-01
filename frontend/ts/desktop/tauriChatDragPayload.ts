import { z } from "zod";
import type { ChatTab } from "../chat/chatTabs.svelte";
import {
  createTransferId,
  getCurrentChatWorkspaceWindowId,
} from "./tauriChatWindowGeometry";
import { chatTabSchema } from "./tauriChatTabParsing";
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

export const dragPayloadSchema = z.strictObject({
  sourceWindowId: z.string().min(1),
  sourceWindowLabel: z.string().min(1),
  transferId: z.string().min(1),
  tab: chatTabSchema,
});

const storedActiveDragSchema = z.strictObject({
  payload: dragPayloadSchema,
  startedAt: z.number().finite(),
});

/**
 * Clones a chat tab with its own copied file input array.
 * 파일 입력 배열을 복사해 채팅 탭을 복제함.
 */
export function cloneTab(tab: ChatTab): ChatTab {
  return { ...tab, fileInput: [...tab.fileInput] };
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

/**
 * Parses a serialized drag payload JSON string with `dragPayloadSchema`,
 * returning null on invalid JSON or shape mismatch.
 * 직렬화된 드래그 페이로드 JSON 문자열을 `dragPayloadSchema`로 파싱하고
 * 잘못된 JSON이나 형태 불일치 시 null을 반환함.
 */
export function parseTauriChatDragPayload(
  value: string,
): TauriChatDragPayload | null {
  try {
    const parsed = dragPayloadSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Persists a validated active drag payload with its start timestamp.
 * 검증된 활성 드래그 페이로드와 시작 시각을 저장함.
 */
export function publishActiveTauriChatDragPayload(
  payload: TauriChatDragPayload,
  startedAt = Date.now(),
): void {
  if (!dragPayloadSchema.safeParse(payload).success) return;
  writeStorage(ACTIVE_DRAG_STORAGE_KEY, {
    payload,
    startedAt,
  } satisfies StoredTauriChatDragPayload);
}

/**
 * Returns the active drag payload if it is valid and has not expired.
 * 유효하고 만료되지 않은 활성 드래그 페이로드를 반환함.
 */
export function getActiveTauriChatDragPayload(
  now = Date.now(),
): TauriChatDragPayload | null {
  const stored = readStoredJson(ACTIVE_DRAG_STORAGE_KEY, storedActiveDragSchema);
  if (!stored) {
    removeStorage(ACTIVE_DRAG_STORAGE_KEY);
    return null;
  }
  if (
    now - stored.startedAt > ACTIVE_DRAG_MAX_AGE_MS ||
    now < stored.startedAt
  ) {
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
