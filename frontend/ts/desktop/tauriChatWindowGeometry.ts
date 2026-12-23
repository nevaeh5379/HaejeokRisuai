import { MAIN_CHAT_WORKSPACE_WINDOW_ID } from "../chat/chatWorkspace";
import { isTauri } from "../core/platform";

export const CHAT_WINDOW_LABEL_PREFIX = "chat-window-";
const WINDOW_KIND_PARAM = "risuWindow";
const WINDOW_ID_PARAM = "workspaceWindowId";
const CHARACTER_NAME_PARAM = "characterName";
const CHAT_NAME_PARAM = "chatName";
const WORKSPACE_WINDOW_KIND = "chat-workspace";

export interface PhysicalPoint {
  x: number;
  y: number;
}
export interface PhysicalArea {
  width: number;
  height: number;
}

export interface TauriWorkspaceWindowHitBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TauriDetachedWindowPlacementInput {
  cursor: PhysicalPoint;
  scaleFactor: number;
  workAreaPosition: PhysicalPoint;
  workAreaSize: PhysicalArea;
  windowWidth: number;
  windowHeight: number;
}

export type TauriOutsideTabDropAction =
  | "transfer"
  | "move-current-window"
  | "create-window";

export interface TauriChatWindowPresentation {
  characterName?: string;
  chatName?: string;
}

export interface TauriChatWorkspaceLaunch {
  windowId: string;
  presentation: TauriChatWindowPresentation;
}

export function resolveTauriOutsideTabDropAction(
  sourceWindowId: string,
  tabCount: number,
  targetWindowId: string | null,
): TauriOutsideTabDropAction {
  if (targetWindowId) return "transfer";
  if (
    sourceWindowId !== MAIN_CHAT_WORKSPACE_WINDOW_ID &&
    sourceWindowId.startsWith(CHAT_WINDOW_LABEL_PREFIX) &&
    tabCount === 1
  ) {
    return "move-current-window";
  }

  return "create-window";
}

export function parseTauriChatWorkspaceLaunch(
  search: string,
): TauriChatWorkspaceLaunch | null {
  const params = new URLSearchParams(search);
  if (params.get(WINDOW_KIND_PARAM) !== WORKSPACE_WINDOW_KIND) return null;
  const windowId = params.get(WINDOW_ID_PARAM)?.trim();
  if (!windowId || !windowId.startsWith(CHAT_WINDOW_LABEL_PREFIX)) return null;
  return {
    windowId,
    presentation: {
      characterName: params.get(CHARACTER_NAME_PARAM)?.trim() || undefined,
      chatName: params.get(CHAT_NAME_PARAM)?.trim() || undefined,
    },
  };
}

export function buildTauriChatWorkspaceWindowUrl(
  windowId: string,
  pathname = "/",
  presentation: TauriChatWindowPresentation = {},
): string {
  const params = new URLSearchParams({
    [WINDOW_KIND_PARAM]: WORKSPACE_WINDOW_KIND,
    [WINDOW_ID_PARAM]: windowId,
  });
  if (presentation.characterName) {
    params.set(CHARACTER_NAME_PARAM, presentation.characterName);
  }
  if (presentation.chatName) params.set(CHAT_NAME_PARAM, presentation.chatName);
  return `${pathname || "/"}?${params.toString()}`;
}

export function getCurrentChatWorkspaceWindowId(
  search = typeof location === "undefined" ? "" : location.search,
): string {
  return (
    parseTauriChatWorkspaceLaunch(search)?.windowId ??
    MAIN_CHAT_WORKSPACE_WINDOW_ID
  );
}

export function isPointOutsideTauriWindow(
  cursor: PhysicalPoint,
  contentPosition: PhysicalPoint,
  contentSize: PhysicalArea,
  margin = 0,
): boolean {
  return (
    cursor.x < contentPosition.x - margin ||
    cursor.x > contentPosition.x + contentSize.width + margin ||
    cursor.y < contentPosition.y - margin ||
    cursor.y > contentPosition.y + contentSize.height + margin
  );
}

export function isWorkspaceWindowId(id: string): boolean {
  return (
    id === MAIN_CHAT_WORKSPACE_WINDOW_ID ||
    id.startsWith(CHAT_WINDOW_LABEL_PREFIX)
  );
}

export function findWorkspaceWindowAtPoint(
  cursor: PhysicalPoint,
  windows: TauriWorkspaceWindowHitBox[],
  sourceWindowId: string,
): string | null {
  const matches = windows.filter(
    (window) =>
      window.id !== sourceWindowId &&
      isWorkspaceWindowId(window.id) &&
      cursor.x >= window.x &&
      cursor.x <= window.x + window.width &&
      cursor.y >= window.y &&
      cursor.y <= window.y + window.height,
  );
  if (matches.length === 0) return null;

  // Auxiliary windows are usually layered above the main window. Prefer them
  // when native bounds overlap, then prefer the smaller (more specific) window.
  matches.sort((a, b) => {
    const aMain = a.id === MAIN_CHAT_WORKSPACE_WINDOW_ID ? 1 : 0;
    const bMain = b.id === MAIN_CHAT_WORKSPACE_WINDOW_ID ? 1 : 0;
    if (aMain !== bMain) return aMain - bMain;
    return a.width * a.height - b.width * b.height;
  });
  return matches[0].id;
}

export async function findTauriWorkspaceWindowUnderCursor(
  sourceWindowId = getCurrentChatWorkspaceWindowId(),
): Promise<string | null> {
  if (!isTauri) return null;
  const [{ getAllWebviewWindows }, { cursorPosition }] = await Promise.all([
    import("@tauri-apps/api/webviewWindow"),
    import("@tauri-apps/api/window"),
  ]);
  const cursor = await cursorPosition();
  const windows = (await getAllWebviewWindows()).filter(
    (window) =>
      window.label !== sourceWindowId && isWorkspaceWindowId(window.label),
  );
  const boxes = await Promise.all(
    windows.map(
      async (window): Promise<TauriWorkspaceWindowHitBox | null> => {
        try {
          const [position, size] = await Promise.all([
            window.outerPosition(),
            window.outerSize(),
          ]);
          return {
            id: window.label,
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
          };
        } catch {
          return null;
        }
      },
    ),
  );
  const hitBoxes: TauriWorkspaceWindowHitBox[] = [];
  for (const box of boxes) {
    if (box !== null) hitBoxes.push(box);
  }
  return findWorkspaceWindowAtPoint(cursor, hitBoxes, sourceWindowId);
}

export function calculateDetachedWindowPlacement(
  input: TauriDetachedWindowPlacementInput,
): { x: number; y: number } {
  const scale =
    Number.isFinite(input.scaleFactor) && input.scaleFactor > 0
      ? input.scaleFactor
      : 1;
  const cursorX = input.cursor.x / scale;
  const cursorY = input.cursor.y / scale;
  const workX = input.workAreaPosition.x / scale;
  const workY = input.workAreaPosition.y / scale;
  const workWidth = input.workAreaSize.width / scale;
  const workHeight = input.workAreaSize.height / scale;

  // Keep the grabbed tab/header close to the pointer instead of placing the
  // pointer on the exact top-left corner of the detached window.
  const desiredX = cursorX - 140;
  const desiredY = cursorY - 18;
  const maxX = Math.max(workX, workX + workWidth - input.windowWidth);
  const maxY = Math.max(workY, workY + workHeight - input.windowHeight);
  return {
    x: Math.round(Math.min(Math.max(desiredX, workX), maxX)),
    y: Math.round(Math.min(Math.max(desiredY, workY), maxY)),
  };
}

export function createWindowId(): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `${CHAT_WINDOW_LABEL_PREFIX}${Date.now().toString(36)}-${random}`;
}

export function createTransferId(): string {
  return globalThis.crypto.randomUUID();
}
