import type {
  ChatTab,
  ChatTabGroup,
  ChatTabsSnapshot,
} from "./chatTabs.svelte";

export const MAIN_CHAT_WORKSPACE_WINDOW_ID = "main";

export interface ChatWorkspaceBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ChatWorkspaceWindowState {
  id: string;
  kind: "main" | "auxiliary";
  tabs: ChatTabsSnapshot;
  bounds?: ChatWorkspaceBounds;
}

export interface ChatWorkspaceSnapshot {
  version: 1;
  windows: ChatWorkspaceWindowState[];
}

function cloneTab(tab: ChatTab): ChatTab {
  return { ...tab, fileInput: [...tab.fileInput] };
}

/**
 * Checks whether a workspace snapshot carries a supported schema version.
 * 워크스페이스 스냅샷이 지원되는 스키마 버전을 담고 있는지 확인합니다.
 *
 * @param version - Version value read from the snapshot. 스냅샷에서 읽은 버전 값입니다.
 * @returns `true` when the version is supported. 버전이 지원되면 `true`입니다.
 */
function isSupportedWorkspaceVersion(version: number): boolean {
  return version === 1;
}

export function cloneTabsSnapshot(
  snapshot: ChatTabsSnapshot,
): ChatTabsSnapshot {
  return {
    tabs: snapshot.tabs.map(cloneTab),
    groups: snapshot.groups.map((group) => ({ ...group })),
    focusedGroupId: snapshot.focusedGroupId,
  };
}

export function createSingleTabSnapshot(tab: ChatTab): ChatTabsSnapshot {
  const groupId = `workspace-group-${tab.id}`;
  return {
    tabs: [{ ...cloneTab(tab), groupId }],
    groups: [{ id: groupId, activeTabId: tab.id }],
    focusedGroupId: groupId,
  };
}

export class ChatWindowManager {
  private windows = new Map<string, ChatWorkspaceWindowState>();

  constructor(mainTabs?: ChatTabsSnapshot) {
    if (mainTabs) this.registerMain(mainTabs);
  }

  registerMain(tabs: ChatTabsSnapshot): ChatWorkspaceWindowState {
    return this.setWindow({
      id: MAIN_CHAT_WORKSPACE_WINDOW_ID,
      kind: "main",
      tabs,
    });
  }

  registerAuxiliary(
    id: string,
    tabs: ChatTabsSnapshot,
    bounds?: ChatWorkspaceBounds,
  ): ChatWorkspaceWindowState {
    if (!id || id === MAIN_CHAT_WORKSPACE_WINDOW_ID) {
      throw new Error("Auxiliary chat windows require a unique non-main id");
    }

    return this.setWindow({ id, kind: "auxiliary", tabs, bounds });
  }

  updateTabs(
    id: string,
    tabs: ChatTabsSnapshot,
  ): ChatWorkspaceWindowState | null {
    const window = this.windows.get(id);
    if (!window) return null;
    window.tabs = cloneTabsSnapshot(tabs);
    return this.cloneWindow(window);
  }

  updateBounds(id: string, bounds: ChatWorkspaceBounds): void {
    const window = this.windows.get(id);
    if (window) window.bounds = { ...bounds };
  }

  removeWindow(id: string): boolean {
    if (id === MAIN_CHAT_WORKSPACE_WINDOW_ID) return false;
    return this.windows.delete(id);
  }

  /**
   * Repairs the source group after a tab was spliced out: drops the group
   * when it became empty, otherwise re-elects its active tab.
   * 탭이 제거된 후 소스 그룹을 복구합니다: 그룹이 비었으면 제거하고,
   * 그렇지 않으면 활성 탭을 새로 선택합니다.
   */
  private repairSourceGroup(
    window: ChatWorkspaceWindowState,
    sourceGroup: ChatTabGroup,
    movedTabId: string,
  ): void {
    const remaining = window.tabs.tabs.filter(
      (tab) => tab.groupId === sourceGroup.id,
    );
    if (remaining.length === 0 && window.tabs.groups.length > 1) {
      const groupIndex = window.tabs.groups.findIndex(
        (group) => group.id === sourceGroup.id,
      );
      window.tabs.groups.splice(groupIndex, 1);
      if (window.tabs.focusedGroupId === sourceGroup.id) {
        window.tabs.focusedGroupId = window.tabs.groups[0]?.id ?? "";
      }
      return;
    }
    if (sourceGroup.activeTabId === movedTabId) {
      sourceGroup.activeTabId = remaining.length > 0 ? remaining[0].id : null;
    }
  }

  /**
   * Resolves the destination group for a moved tab, preferring the explicit
   * target, then the focused group, then the first group.
   * 이동할 탭의 대상 그룹을 결정합니다: 명시적 대상을 먼저, 그 다음 포커스된
   * 그룹, 그 다음 첫 그룹을 선택합니다.
   */
  private resolveTargetGroup(
    window: ChatWorkspaceWindowState,
    targetGroupId?: string,
  ): ChatTabGroup | undefined {
    const groups = window.tabs.groups;
    return (
      groups.find((group) => group.id === targetGroupId) ??
      groups.find((group) => group.id === window.tabs.focusedGroupId) ??
      groups[0]
    );
  }

  moveTab(
    tabId: string,
    sourceWindowId: string,
    targetWindowId: string,
    targetGroupId?: string,
  ): ChatTab | null {
    if (sourceWindowId === targetWindowId) return null;
    const sourceWindow = this.windows.get(sourceWindowId);
    const targetWindow = this.windows.get(targetWindowId);
    if (!sourceWindow || !targetWindow) return null;

    const sourceTabs = sourceWindow.tabs.tabs;
    const tabIndex = sourceTabs.findIndex((tab) => tab.id === tabId);
    if (tabIndex === -1) return null;
    const sourceTab = sourceTabs[tabIndex];

    if (targetWindow.tabs.tabs.some((tab) => tab.id === tabId)) return null;

    const sourceGroups = sourceWindow.tabs.groups;
    const sourceGroup = sourceGroups.find(
      (group) => group.id === sourceTab.groupId,
    );
    if (!sourceGroup) return null;

    sourceTabs.splice(tabIndex, 1);
    this.repairSourceGroup(sourceWindow, sourceGroup, tabId);

    const targetGroup = this.resolveTargetGroup(targetWindow, targetGroupId);
    if (!targetGroup) return null;
    const moved = {
      ...cloneTab(sourceTab),
      groupId: targetGroup.id,
      unread: false,
    };
    targetWindow.tabs.tabs.push(moved);
    targetGroup.activeTabId = moved.id;
    targetWindow.tabs.focusedGroupId = targetGroup.id;
    return cloneTab(moved);
  }

  getWindow(id: string): ChatWorkspaceWindowState | null {
    const window = this.windows.get(id);
    return window ? this.cloneWindow(window) : null;
  }

  listWindows(): ChatWorkspaceWindowState[] {
    const list: ChatWorkspaceWindowState[] = [];
    for (const window of this.windows.values()) {
      list.push(this.cloneWindow(window));
    }

    return list;
  }

  snapshot(): ChatWorkspaceSnapshot {
    return { version: 1, windows: this.listWindows() };
  }

  restore(snapshot: ChatWorkspaceSnapshot): void {
    if (!isSupportedWorkspaceVersion(snapshot.version)) {
      throw new Error("Unsupported chat workspace version");
    }
    this.windows.clear();
    for (const window of snapshot.windows) {
      this.windows.set(window.id, this.cloneWindow(window));
    }
  }

  private setWindow(
    window: ChatWorkspaceWindowState,
  ): ChatWorkspaceWindowState {
    const cloned = this.cloneWindow(window);
    this.windows.set(window.id, cloned);
    return this.cloneWindow(cloned);
  }

  private cloneWindow(
    window: ChatWorkspaceWindowState,
  ): ChatWorkspaceWindowState {
    return {
      ...window,
      tabs: cloneTabsSnapshot(window.tabs),
      bounds: window.bounds ? { ...window.bounds } : undefined,
    };
  }
}
