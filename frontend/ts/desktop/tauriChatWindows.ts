import type { ChatTab, ChatTabsSnapshot } from "../chat/chatTabs.svelte";
import { isLinuxCsdActive } from "./linuxWindowIntegration";
import {
  ChatWindowManager,
  MAIN_CHAT_WORKSPACE_WINDOW_ID,
  cloneTabsSnapshot,
  createSingleTabSnapshot,
  type ChatWorkspaceBounds,
} from "../chat/chatWorkspace";
import {
  isTauri,
  isTauriLinux,
  isTauriMacOS,
  isTauriWindows,
} from "../core/platform";
import type { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { WebviewOptions } from "@tauri-apps/api/webview";
import type { WindowOptions } from "@tauri-apps/api/window";
import {
  buildTauriChatWorkspaceWindowUrl,
  calculateDetachedWindowPlacement,
  CHAT_WINDOW_LABEL_PREFIX,
  createTransferId,
  createWindowId,
  findTauriWorkspaceWindowUnderCursor,
  getCurrentChatWorkspaceWindowId,
  isPointOutsideTauriWindow,
  isWorkspaceWindowId,
  parseTauriChatWorkspaceLaunch,
} from "./tauriChatWindowGeometry";
import type { TauriChatWindowPresentation } from "./tauriChatWindowGeometry";
import {
  cloneTab,
  dragPayloadSchema,
} from "./tauriChatDragPayload";
import type { TauriChatDragPayload } from "./tauriChatDragPayload";
import {
  readStoredJson,
  removeStorage,
  tabsSnapshotSchema,
  workspaceSnapshotSchema,
  writeStorage,
} from "./tauriChatWorkspaceStorage";

export {
  resolveTauriOutsideTabDropAction,
  parseTauriChatWorkspaceLaunch,
  buildTauriChatWorkspaceWindowUrl,
  getCurrentChatWorkspaceWindowId,
  isPointOutsideTauriWindow,
  findWorkspaceWindowAtPoint,
  calculateDetachedWindowPlacement,
  findTauriWorkspaceWindowUnderCursor,
} from "./tauriChatWindowGeometry";
export type {
  TauriWorkspaceWindowHitBox,
  TauriDetachedWindowPlacementInput,
  TauriOutsideTabDropAction,
  TauriChatWindowPresentation,
  TauriChatWorkspaceLaunch,
} from "./tauriChatWindowGeometry";
export {
  createTauriChatDragPayload,
  serializeTauriChatDragPayload,
  parseTauriChatDragPayload,
  publishActiveTauriChatDragPayload,
  getActiveTauriChatDragPayload,
  clearActiveTauriChatDragPayload,
} from "./tauriChatDragPayload";
export type { TauriChatDragPayload } from "./tauriChatDragPayload";

const WORKSPACE_STATE_EVENT = "risu://chat-workspace-state";
const WORKSPACE_WINDOW_CLOSED_EVENT = "risu://chat-workspace-window-closed";
const TAB_TRANSFER_ACK_EVENT = "risu://chat-workspace-tab-transfer-ack";
const TAB_TRANSFER_REQUEST_EVENT = "risu://chat-workspace-tab-transfer-request";
const DOCK_PREVIEW_EVENT = "risu://chat-workspace-dock-preview";
const WORKSPACE_STORAGE_KEY = "risu:chat-workspace:v1";
const WINDOW_STORAGE_PREFIX = "risu:chat-workspace-window:";
const LAUNCH_STORAGE_PREFIX = "risu:chat-workspace-launch:";
export const TAURI_CHAT_DRAG_MIME = "application/x-risu-chat-tab";

interface TauriDockPreviewPayload {
  transferId: string;
  active: boolean;
}

interface TauriWorkspaceStatePayload {
  windowId: string;
  tabs: ChatTabsSnapshot;
  bounds?: ChatWorkspaceBounds;
}

type AuxiliaryWindowOptions = Omit<
  WebviewOptions,
  "x" | "y" | "width" | "height"
> &
  WindowOptions;

interface AuxiliaryWindowRequest {
  windowId: string;
  tabs: ChatTabsSnapshot;
  title: string;
  presentation: TauriChatWindowPresentation;
  bounds?: ChatWorkspaceBounds;
}

interface AuxiliaryWindowLayout {
  appName: string;
  placement: { x: number; y: number } | undefined;
  width: number;
  height: number;
}

const chatWindowManager = new ChatWindowManager();
const runtimeState: { cleanup: (() => void) | null } = { cleanup: null };
let dockPreviewTargetWindowId: string | null = null;
let dockPreviewTransferId: string | null = null;
let dockPreviewExpiryTimer: ReturnType<typeof setTimeout> | null = null;

function persistWorkspaceManager(): void {
  writeStorage(WORKSPACE_STORAGE_KEY, chatWindowManager.snapshot());
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("risu:workspace-menu-refresh"));
  }
}

async function getDetachedWindowPlacement(
  windowWidth: number,
  windowHeight: number,
): Promise<{ x: number; y: number } | undefined> {
  try {
    const { cursorPosition, monitorFromPoint } =
      await import("@tauri-apps/api/window");
    const cursor = await cursorPosition();
    const monitor = await monitorFromPoint(cursor.x, cursor.y);
    if (!monitor) return undefined;
    return calculateDetachedWindowPlacement({
      cursor,
      scaleFactor: monitor.scaleFactor,
      workAreaPosition: monitor.workArea.position,
      workAreaSize: monitor.workArea.size,
      windowWidth,
      windowHeight,
    });
  } catch (error) {
    console.warn(
      "[TauriChatWorkspace] Failed to place detached window at cursor",
      error,
    );
    return undefined;
  }
}

export async function moveCurrentTauriWorkspaceWindowToCursor(): Promise<boolean> {
  if (!isTauri) return false;
  const windowId = getCurrentChatWorkspaceWindowId();
  if (windowId === MAIN_CHAT_WORKSPACE_WINDOW_ID) return false;

  try {
    const [{ getCurrentWebviewWindow }, windowApi] = await Promise.all([
      import("@tauri-apps/api/webviewWindow"),
      import("@tauri-apps/api/window"),
    ]);
    const current = getCurrentWebviewWindow();
    const cursor = await windowApi.cursorPosition();
    const monitor = await windowApi.monitorFromPoint(cursor.x, cursor.y);
    if (!monitor) return false;
    const [size, currentScale] = await Promise.all([
      current.outerSize(),
      current.scaleFactor(),
    ]);
    const placement = calculateDetachedWindowPlacement({
      cursor,
      scaleFactor: monitor.scaleFactor,
      workAreaPosition: monitor.workArea.position,
      workAreaSize: monitor.workArea.size,
      windowWidth: size.width / currentScale,
      windowHeight: size.height / currentScale,
    });
    await current.setPosition(
      new windowApi.LogicalPosition(placement.x, placement.y),
    );
    return true;
  } catch (error) {
    console.warn(
      "[TauriChatWorkspace] Failed to move auxiliary window to cursor",
      error,
    );
    return false;
  }
}

async function emitDockPreview(
  targetWindowId: string,
  transferId: string,
  active: boolean,
): Promise<void> {
  const { getCurrentWebviewWindow } =
    await import("@tauri-apps/api/webviewWindow");
  await getCurrentWebviewWindow().emitTo(targetWindowId, DOCK_PREVIEW_EVENT, {
    transferId,
    active,
  } satisfies TauriDockPreviewPayload);
}

export async function updateTauriChatDockPreview(
  payload: TauriChatDragPayload,
): Promise<string | null> {
  if (!isTauri || !dragPayloadSchema.safeParse(payload).success) return null;
  const targetWindowId = await findTauriWorkspaceWindowUnderCursor(
    payload.sourceWindowId,
  );
  if (
    dockPreviewTargetWindowId &&
    dockPreviewTargetWindowId !== targetWindowId
  ) {
    await emitDockPreview(
      dockPreviewTargetWindowId,
      dockPreviewTransferId ?? payload.transferId,
      false,
    );
  }

  dockPreviewTargetWindowId = targetWindowId;
  dockPreviewTransferId = payload.transferId;
  if (targetWindowId) {
    await emitDockPreview(targetWindowId, payload.transferId, true);
  }

  return targetWindowId;
}

export async function clearTauriChatDockPreview(
  payload?: TauriChatDragPayload,
): Promise<void> {
  if (!dockPreviewTargetWindowId) return;
  const targetWindowId = dockPreviewTargetWindowId;
  const transferId = dockPreviewTransferId ?? payload?.transferId;
  dockPreviewTargetWindowId = null;
  dockPreviewTransferId = null;
  if (!transferId) return;
  try {
    await emitDockPreview(targetWindowId, transferId, false);
  } catch {
    // The target may have closed while a drag was active.
  }
}

function setCurrentWindowDockPreview(payload: TauriDockPreviewPayload): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (payload.active) {
    root.dataset.risuChatDockPreview = "true";
    root.dataset.risuChatDockPreviewTransfer = payload.transferId;
    if (dockPreviewExpiryTimer) clearTimeout(dockPreviewExpiryTimer);
    dockPreviewExpiryTimer = setTimeout(() => {
      if (root.dataset.risuChatDockPreviewTransfer !== payload.transferId) {
        return;
      }
      delete root.dataset.risuChatDockPreview;
      delete root.dataset.risuChatDockPreviewTransfer;
      dockPreviewExpiryTimer = null;
    }, 350);
    return;
  }
  if (root.dataset.risuChatDockPreviewTransfer !== payload.transferId) return;
  if (dockPreviewExpiryTimer) clearTimeout(dockPreviewExpiryTimer);
  dockPreviewExpiryTimer = null;
  delete root.dataset.risuChatDockPreview;
  delete root.dataset.risuChatDockPreviewTransfer;
}

/**
 * Resolves the app display name used in auxiliary window titles.
 * 보조 창 제목에 사용하는 앱 표시 이름을 해석함.
 */
async function resolveWindowAppName(): Promise<string> {
  // Window titles use the Windows display language, independently of chat UI.
  if (!isTauriWindows) return "HaejeokRisuai";
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("get_app_display_name");
}

/**
 * Builds the WebviewWindow options for an auxiliary chat window.
 * 보조 채팅 창용 WebviewWindow 옵션을 생성함.
 */
function buildAuxiliaryWindowOptions(
  windowId: string,
  title: string,
  presentation: TauriChatWindowPresentation,
  layout: AuxiliaryWindowLayout,
): AuxiliaryWindowOptions {
  return {
    url: buildTauriChatWorkspaceWindowUrl(
      windowId,
      location.pathname,
      presentation,
    ),
    title: title ? `${title} - ${layout.appName}` : layout.appName,
    x: layout.placement?.x,
    y: layout.placement?.y,
    width: layout.width,
    height: layout.height,
    minWidth: 300,
    minHeight: 500,
    resizable: true,
    decorations: !isTauriLinux || !isLinuxCsdActive(),
    transparent: isTauriLinux || isTauriMacOS || isTauriWindows,
    titleBarStyle: isTauriMacOS ? "overlay" : undefined,
    hiddenTitle: isTauriMacOS,
    // Linux keeps the first frame hidden while the native Wayland plugin
    // installs blur and records the decoration mode selected at construction.
    visible: !isTauriLinux,
    focus: true,
  };
}

async function openAuxiliaryWindow(
  request: AuxiliaryWindowRequest,
): Promise<boolean> {
  if (!isTauri) return false;
  const appName = await resolveWindowAppName();
  writeStorage(
    `${LAUNCH_STORAGE_PREFIX}${request.windowId}`,
    cloneTabsSnapshot(request.tabs),
  );
  writeStorage(
    `${WINDOW_STORAGE_PREFIX}${request.windowId}`,
    cloneTabsSnapshot(request.tabs),
  );

  const width =
    request.bounds?.width ?? Math.max(720, Math.min(window.innerWidth, 1280));
  const height =
    request.bounds?.height ?? Math.max(600, Math.min(window.innerHeight, 960));
  const placement = request.bounds
    ? { x: request.bounds.x, y: request.bounds.y }
    : await getDetachedWindowPlacement(width, height);

  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const { LogicalPosition } = await import("@tauri-apps/api/dpi");
  const options = buildAuxiliaryWindowOptions(
    request.windowId,
    request.title,
    request.presentation,
    { appName, placement, width, height },
  );
  if (isTauriMacOS) {
    options.trafficLightPosition = new LogicalPosition(12, 22);
  }
  const child = new WebviewWindow(request.windowId, options);

  return new Promise<boolean>((resolve, reject) => {
    void child.once("tauri://created", () => resolve(true));
    void child.once("tauri://error", (event) => {
      removeStorage(`${LAUNCH_STORAGE_PREFIX}${request.windowId}`);
      reject(
        new Error(
          `Failed to create auxiliary chat window: ${String(event.payload)}`,
        ),
      );
    });
  });
}

export async function moveTabToNewTauriWorkspaceWindow(
  tab: ChatTab,
  title = "",
  presentation: TauriChatWindowPresentation = {},
): Promise<boolean> {
  if (!isTauri) return false;
  const windowId = createWindowId();
  const tabs = createSingleTabSnapshot(tab);
  const created = await openAuxiliaryWindow({
    windowId,
    tabs,
    title,
    presentation,
  });
  if (!created) return false;
  if (getCurrentChatWorkspaceWindowId() === MAIN_CHAT_WORKSPACE_WINDOW_ID) {
    chatWindowManager.registerAuxiliary(windowId, tabs);
    persistWorkspaceManager();
  }
  return true;
}

export async function openChatInNewTauriWindow(
  tab: ChatTab,
  title = "",
  presentation: TauriChatWindowPresentation = {},
): Promise<boolean> {
  const duplicate = cloneTab(tab);
  duplicate.id = createTransferId();
  return moveTabToNewTauriWorkspaceWindow(duplicate, title, presentation);
}

export async function restoreTauriChatWorkspaceWindowState(
  search = location.search,
): Promise<boolean> {
  if (!isTauri) return false;
  const launch = parseTauriChatWorkspaceLaunch(search);
  if (!launch) return false;

  const key = `${LAUNCH_STORAGE_PREFIX}${launch.windowId}`;
  const snapshot =
    readStoredJson(key, tabsSnapshotSchema) ??
    readStoredJson(
      `${WINDOW_STORAGE_PREFIX}${launch.windowId}`,
      tabsSnapshotSchema,
    );
  if (!snapshot) return false;
  removeStorage(key);

  const { chatTabsStore, navigateToChatTab } =
    await import("../chat/chatTabs.svelte");
  chatTabsStore.restoreSnapshot(snapshot);
  const active = chatTabsStore.activeTab;
  if (!active) {
    console.error(
      "[TauriChatWorkspace] Restored auxiliary window has no active tab",
      launch.windowId,
    );
    return false;
  }
  const navigated = await navigateToChatTab(active.id);
  if (!navigated) {
    console.error(
      "[TauriChatWorkspace] Failed to navigate restored auxiliary tab",
      {
        windowId: launch.windowId,
        tabId: active.id,
        characterId: active.characterId,
        chatId: active.chatId,
      },
    );
    return false;
  }
  await publishCurrentTauriChatWorkspaceState();
  return true;
}

async function readCurrentWindowBounds(): Promise<
  ChatWorkspaceBounds | undefined
> {
  if (!isTauri) return undefined;
  try {
    const { getCurrentWebviewWindow } =
      await import("@tauri-apps/api/webviewWindow");
    const current = getCurrentWebviewWindow();
    const [position, size, scale] = await Promise.all([
      current.outerPosition(),
      current.outerSize(),
      current.scaleFactor(),
    ]);
    return {
      x: Math.round(position.x / scale),
      y: Math.round(position.y / scale),
      width: Math.round(size.width / scale),
      height: Math.round(size.height / scale),
    };
  } catch {
    return undefined;
  }
}

export async function publishCurrentTauriChatWorkspaceState(): Promise<void> {
  if (!isTauri) return;
  const { chatTabsStore } = await import("../chat/chatTabs.svelte");
  const windowId = getCurrentChatWorkspaceWindowId();
  const tabs = chatTabsStore.snapshot();
  const bounds = await readCurrentWindowBounds();
  writeStorage(`${WINDOW_STORAGE_PREFIX}${windowId}`, tabs);

  if (windowId === MAIN_CHAT_WORKSPACE_WINDOW_ID) {
    chatWindowManager.registerMain(tabs);
    if (bounds) chatWindowManager.updateBounds(windowId, bounds);
    persistWorkspaceManager();
    return;
  }

  const { getCurrentWebviewWindow } =
    await import("@tauri-apps/api/webviewWindow");
  await getCurrentWebviewWindow().emitTo(
    MAIN_CHAT_WORKSPACE_WINDOW_ID,
    WORKSPACE_STATE_EVENT,
    {
      windowId,
      tabs,
      bounds,
    } satisfies TauriWorkspaceStatePayload,
  );
}

/**
 * Registers the dock-preview listener on the current window.
 * 현재 창에 도크 미리보기 리스너를 등록함.
 */
async function registerDockPreviewListener(
  current: WebviewWindow,
  cleanups: Array<() => void>,
): Promise<void> {
  cleanups.push(
    await current.listen<TauriDockPreviewPayload>(
      DOCK_PREVIEW_EVENT,
      (event) => {
        const payload = event.payload;
        if (
          typeof payload.transferId !== "string" ||
          typeof payload.active !== "boolean"
        ) {
          return;
        }
        setCurrentWindowDockPreview(payload);
      },
    ),
  );
}

/**
 * Registers the tab-transfer-request listener on the current window.
 * 현재 창에 탭 전달 요청 리스너를 등록함.
 */
async function registerTabTransferListener(
  current: WebviewWindow,
  windowId: string,
  cleanups: Array<() => void>,
): Promise<void> {
  cleanups.push(
    await current.listen<TauriChatDragPayload>(
      TAB_TRANSFER_REQUEST_EVENT,
      (event) => {
        const payload = event.payload;
        if (
          !dragPayloadSchema.safeParse(payload).success ||
          payload.sourceWindowId === windowId
        ) {
          return;
        }
        void acceptTauriChatTabDrop(payload);
      },
    ),
  );
}

/**
 * Registers workspace-state and window-closed listeners for the main window.
 * 메인 창용 워크스페이스 상태 및 창 닫힘 리스너를 등록함.
 */
async function registerWorkspaceWindowListeners(
  current: WebviewWindow,
  cleanups: Array<() => void>,
): Promise<void> {
  cleanups.push(
    await current.listen<TauriWorkspaceStatePayload>(
      WORKSPACE_STATE_EVENT,
      (event) => {
        const payload = event.payload;
        if (!payload.windowId.startsWith(CHAT_WINDOW_LABEL_PREFIX)) return;
        const existing = chatWindowManager.getWindow(payload.windowId);
        if (existing) {
          chatWindowManager.updateTabs(payload.windowId, payload.tabs);
        } else {
          chatWindowManager.registerAuxiliary(
            payload.windowId,
            payload.tabs,
            payload.bounds,
          );
        }
        if (payload.bounds) {
          chatWindowManager.updateBounds(payload.windowId, payload.bounds);
        }
        persistWorkspaceManager();
      },
    ),
  );
  cleanups.push(
    await current.listen<string>(WORKSPACE_WINDOW_CLOSED_EVENT, (event) => {
      if (!event.payload.startsWith(CHAT_WINDOW_LABEL_PREFIX)) return;
      chatWindowManager.removeWindow(event.payload);
      removeStorage(`${WINDOW_STORAGE_PREFIX}${event.payload}`);
      persistWorkspaceManager();
    }),
  );
}

/**
 * Registers move/resize/close listeners for an auxiliary window.
 * 보조 창용 이동/크기 변경/닫기 리스너를 등록함.
 */
async function registerAuxiliaryWindowListeners(
  current: WebviewWindow,
  windowId: string,
  cleanups: Array<() => void>,
): Promise<void> {
  cleanups.push(
    await current.onMoved(() => {
      void publishCurrentTauriChatWorkspaceState();
    }),
  );
  cleanups.push(
    await current.onResized(() => {
      void publishCurrentTauriChatWorkspaceState();
    }),
  );
  cleanups.push(
    await current.onCloseRequested(() => {
      void current.emitTo(
        MAIN_CHAT_WORKSPACE_WINDOW_ID,
        WORKSPACE_WINDOW_CLOSED_EVENT,
        windowId,
      );
    }),
  );
  await publishCurrentTauriChatWorkspaceState();
}

/**
 * Restores persisted manager state and prunes dead auxiliary windows.
 * 지속된 매니저 상태를 복원하고 종료된 보조 창을 제거함.
 */
async function initializeMainWindowWorkspace(): Promise<void> {
  const persisted = readStoredJson(
    WORKSPACE_STORAGE_KEY,
    workspaceSnapshotSchema,
  );
  if (persisted) {
    try {
      chatWindowManager.restore(persisted);
    } catch {
      /* ignore stale layout */
    }
  }

  const { getAllWebviewWindows } =
    await import("@tauri-apps/api/webviewWindow");
  const liveWindowIds = new Set(
    (await getAllWebviewWindows()).map((window) => window.label),
  );
  for (const window of chatWindowManager.listWindows()) {
    if (window.kind === "auxiliary" && !liveWindowIds.has(window.id)) {
      chatWindowManager.removeWindow(window.id);
      removeStorage(`${WINDOW_STORAGE_PREFIX}${window.id}`);
    }
  }

  await publishCurrentTauriChatWorkspaceState();
}

export async function initializeTauriChatWorkspaceRuntime(): Promise<void> {
  if (!isTauri || runtimeState.cleanup) return;
  const { getCurrentWebviewWindow } =
    await import("@tauri-apps/api/webviewWindow");
  const current = getCurrentWebviewWindow();
  const windowId = getCurrentChatWorkspaceWindowId();
  const cleanups: Array<() => void> = [];

  await registerDockPreviewListener(current, cleanups);
  await registerTabTransferListener(current, windowId, cleanups);

  if (windowId === MAIN_CHAT_WORKSPACE_WINDOW_ID) {
    await initializeMainWindowWorkspace();
    await registerWorkspaceWindowListeners(current, cleanups);
  } else {
    await registerAuxiliaryWindowListeners(current, windowId, cleanups);
  }

  runtimeState.cleanup = () => {
    for (const cleanup of cleanups) cleanup();
    if (dockPreviewExpiryTimer) clearTimeout(dockPreviewExpiryTimer);
    dockPreviewExpiryTimer = null;
    if (typeof document !== "undefined") {
      delete document.documentElement.dataset.risuChatDockPreview;
      delete document.documentElement.dataset.risuChatDockPreviewTransfer;
    }
    runtimeState.cleanup = null;
  };
}

export function getTauriChatWindowManager(): ChatWindowManager {
  return chatWindowManager;
}

export async function requestTauriChatTabTransferToWindow(
  payload: TauriChatDragPayload,
  targetWindowId: string,
  timeoutMs = 1500,
): Promise<boolean> {
  if (
    !isTauri ||
    !dragPayloadSchema.safeParse(payload).success ||
    !isWorkspaceWindowId(targetWindowId) ||
    targetWindowId === payload.sourceWindowId
  ) {
    return false;
  }

  const { getCurrentWebviewWindow } =
    await import("@tauri-apps/api/webviewWindow");
  const current = getCurrentWebviewWindow();
  if (current.label !== payload.sourceWindowLabel) return false;

  let resolveAck: (accepted: boolean) => void = () => {};
  const ack = new Promise<boolean>((resolve) => {
    resolveAck = resolve;
  });
  const unlisten = await current.listen<TauriChatDragPayload>(
    TAB_TRANSFER_ACK_EVENT,
    (event) => {
      const received = event.payload;
      if (!dragPayloadSchema.safeParse(received).success) return;
      if (received.transferId !== payload.transferId) return;
      if (received.sourceWindowId !== payload.sourceWindowId) return;
      if (received.tab.id !== payload.tab.id) return;
      resolveAck(true);
    },
  );
  const timer = setTimeout(() => resolveAck(false), timeoutMs);
  try {
    await current.emitTo(targetWindowId, TAB_TRANSFER_REQUEST_EVENT, payload);
    return await ack;
  } catch (error) {
    console.error("[TauriChatWorkspace] Failed to request tab transfer", error);
    return false;
  } finally {
    clearTimeout(timer);
    unlisten();
  }
}

export async function watchTauriChatTabTransferAck(
  payload: TauriChatDragPayload,
  onAccepted: () => void,
): Promise<() => void> {
  if (!isTauri || !dragPayloadSchema.safeParse(payload).success) return () => {};
  const { getCurrentWebviewWindow } =
    await import("@tauri-apps/api/webviewWindow");
  const current = getCurrentWebviewWindow();
  if (current.label !== payload.sourceWindowLabel) return () => {};
  return current.listen<TauriChatDragPayload>(
    TAB_TRANSFER_ACK_EVENT,
    (event) => {
      const ack = event.payload;
      if (!dragPayloadSchema.safeParse(ack).success) return;
      if (
        ack.transferId !== payload.transferId ||
        ack.sourceWindowId !== payload.sourceWindowId
      ) {
        return;
      }
      if (ack.tab.id !== payload.tab.id) return;
      onAccepted();
    },
  );
}

/**
 * Waits a frame and checks that the transferred tab is rendered.
 * 한 프레임을 기다린 뒤 전달된 탭이 렌더링되었는지 확인함.
 */
async function confirmTransferredTabVisible(tabId: string): Promise<boolean> {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => resolve()),
  );
  return Boolean(
    document.querySelector(`[data-chat-tab-id="${CSS.escape(tabId)}"]`),
  );
}

/**
 * Rolls back a failed tab drop: detaches the tab and restores navigation.
 * 실패한 탭 드롭을 롤백함: 탭을 분리하고 내비게이션을 복원함.
 */
async function rollbackTauriChatTabDrop(
  tabId: string,
  previousActiveId: string | null,
): Promise<void> {
  const { chatTabsStore, navigateToChatTab } =
    await import("../chat/chatTabs.svelte");
  chatTabsStore.detach(tabId);
  if (
    previousActiveId &&
    chatTabsStore.tabs.some((item) => item.id === previousActiveId)
  ) {
    await navigateToChatTab(previousActiveId);
  }
}

export async function acceptTauriChatTabDrop(
  payload: TauriChatDragPayload,
  groupId?: string,
  targetIndex?: number,
): Promise<boolean> {
  if (!isTauri || !dragPayloadSchema.safeParse(payload).success) return false;
  const targetWindowId = getCurrentChatWorkspaceWindowId();
  if (payload.sourceWindowId === targetWindowId) return false;

  const { chatTabsStore, navigateToChatTab } =
    await import("../chat/chatTabs.svelte");
  const previousActiveId = chatTabsStore.activeTabId;
  const targetGroupId = groupId ?? chatTabsStore.focusedGroupId;
  const tab = chatTabsStore.importTransferredTab(
    payload.tab,
    targetGroupId,
    targetIndex ?? chatTabsStore.tabsForGroup(targetGroupId).length,
  );
  if (!tab) return false;

  try {
    let accepted = await navigateToChatTab(tab.id);
    if (accepted) {
      accepted = await confirmTransferredTabVisible(tab.id);
    }
    if (!accepted) throw new Error("Transferred tab did not become visible");
    await publishCurrentTauriChatWorkspaceState();
    const { getCurrentWebviewWindow } =
      await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().emitTo(
      payload.sourceWindowLabel,
      TAB_TRANSFER_ACK_EVENT,
      payload,
    );
    return true;
  } catch (error) {
    console.error("[TauriChatWorkspace] Failed to accept tab transfer", error);
    await rollbackTauriChatTabDrop(tab.id, previousActiveId);
    await publishCurrentTauriChatWorkspaceState();
    return false;
  }
}

export async function completeCurrentTauriTabTransfer(
  payload: TauriChatDragPayload,
): Promise<boolean> {
  if (
    !isTauri ||
    getCurrentChatWorkspaceWindowId() !== payload.sourceWindowId
  ) {
    return false;
  }
  const { chatTabsStore, navigateToChatTab } =
    await import("../chat/chatTabs.svelte");
  const { selectedCharID } = await import("../core/stores.svelte");
  const result = chatTabsStore.detach(payload.tab.id);
  if (result.becameEmpty) selectedCharID.set(-1);
  else if (result.activeChanged && result.activeTab) {
    await navigateToChatTab(result.activeTab.id);
  }
  await publishCurrentTauriChatWorkspaceState();
  if (
    result.becameEmpty &&
    payload.sourceWindowId !== MAIN_CHAT_WORKSPACE_WINDOW_ID
  ) {
    const { getCurrentWebviewWindow } =
      await import("@tauri-apps/api/webviewWindow");
    const current = getCurrentWebviewWindow();
    await current.emitTo(
      MAIN_CHAT_WORKSPACE_WINDOW_ID,
      WORKSPACE_WINDOW_CLOSED_EVENT,
      payload.sourceWindowId,
    );
    await current.close();
  }
  return true;
}

export async function isCurrentTauriCursorOutsideWindow(
  margin = 4,
): Promise<boolean> {
  if (!isTauri) return false;
  const [{ getCurrentWebviewWindow }, { cursorPosition }] = await Promise.all([
    import("@tauri-apps/api/webviewWindow"),
    import("@tauri-apps/api/window"),
  ]);
  const current = getCurrentWebviewWindow();
  const [cursor, position, size] = await Promise.all([
    cursorPosition(),
    current.outerPosition(),
    current.outerSize(),
  ]);
  return isPointOutsideTauriWindow(cursor, position, size, margin);
}
