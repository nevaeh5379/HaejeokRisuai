import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { SvelteMap, SvelteSet } from "svelte/reactivity";

export interface ChatTab {
  id: string;
  groupId: string;
  characterId: string;
  chatId: string;
  unread: boolean;
  draft: string;
  translatedDraft: string;
  fileInput: string[];
  characterName?: string;
  chatName?: string;
}

export interface ChatTarget {
  characterId: string;
  chatId: string;
  characterName: string;
  chatName: string;
}

export interface ChatTabGroup {
  id: string;
  activeTabId: string | null;
}

export interface ChatTabsSnapshot {
  tabs: ChatTab[];
  groups: ChatTabGroup[];
  focusedGroupId: string;
}

const MAX_CHAT_GROUPS = 2;

let fallbackIdCounter = 0;

/**
 * Creates a unique chat tab or group identifier using Web Crypto with a monotonic fallback.
 * Web Crypto를 우선 사용하고 단조 증가 폴백으로 고유한 채팅 탭/그룹 식별자를 생성함.
 */
function createTabEntityId(prefix: string): string {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    // Fall back to getRandomValues or monotonic counter when randomUUID is unavailable.
  }
  try {
    const bytes = new Uint32Array(2);
    globalThis.crypto.getRandomValues(bytes);
    return `${prefix}-${Date.now()}-${bytes[0].toString(36)}${bytes[1].toString(36)}`;
  } catch {
    fallbackIdCounter += 1;
    return `${prefix}-${Date.now()}-${fallbackIdCounter}`;
  }
}

function createGroupId(): string {
  return createTabEntityId("chat-group");
}

function createTabId(): string {
  return createTabEntityId("chat-tab");
}

/**
 * Resolves the active-selection character/chat pair through SQL reads.
 * 활성 선택 캐릭터/채팅 쌍을 SQL 조회로 해석함.
 */
async function findActiveSelectionTarget(
  chatId: string,
): Promise<ChatTarget | null> {
  const characterId = activeSelection.chaId;
  if (!characterId) return null;
  try {
    const sql = await getSqlStorage();
    const [character, chat] = await Promise.all([
      sql.character.read(characterId, "name"),
      sql.chat.read(chatId, "name"),
    ]);
    return {
      characterId,
      chatId,
      characterName: character.name || "RisuAI",
      chatName: chat.name || "Chat",
    };
  } catch {
    return null;
  }
}

/**
 * Resolves a chat target through the recent-chat list when it is not the
 * active selection.
 * 활성 선택이 아닌 채팅 대상은 최근 채팅 목록으로 해석함.
 */
async function findRecentChatTarget(chatId: string): Promise<ChatTarget | null> {
  try {
    const sql = await getSqlStorage();
    const rows = await sql.chat.listRecent(200);
    const row = rows.find((r) => r.chatId === chatId);
    if (!row) return null;
    return {
      characterId: row.characterId,
      chatId,
      characterName: row.characterName || "RisuAI",
      chatName: row.chatName || "Chat",
    };
  } catch {
    return null;
  }
}

export async function findChatTarget(
  chatId: string,
): Promise<ChatTarget | null> {
  if (!chatId) return null;
  if (chatId === activeSelection.chatId && activeSelection.chaId) {
    return findActiveSelectionTarget(chatId);
  }
  return findRecentChatTarget(chatId);
}

export class ChatTabsStore {
  tabs = $state<ChatTab[]>([]);
  groups = $state<ChatTabGroup[]>([{ id: createGroupId(), activeTabId: null }]);
  focusedGroupId = $state(this.groups[0].id);
  navigating = $state(false);

  snapshot(): ChatTabsSnapshot {
    return {
      tabs: this.tabs.map((tab) => ({ ...tab, fileInput: [...tab.fileInput] })),
      groups: this.groups.map((group) => ({ ...group })),
      focusedGroupId: this.focusedGroupId,
    };
  }

  restoreSnapshot(snapshot: ChatTabsSnapshot): void {
    const groups = snapshot.groups.length
      ? snapshot.groups.map((group) => ({ ...group }))
      : [{ id: createGroupId(), activeTabId: null }];
    const groupIds = new SvelteSet(groups.map((group) => group.id));
    const fallbackGroupId = groups[0].id;
    const tabs = snapshot.tabs.map((tab) => ({
      ...tab,
      groupId: groupIds.has(tab.groupId) ? tab.groupId : fallbackGroupId,
      fileInput: [...tab.fileInput],
    }));

    for (const group of groups) {
      const groupTabs = tabs.filter((tab) => tab.groupId === group.id);
      if (!groupTabs.some((tab) => tab.id === group.activeTabId)) {
        group.activeTabId = groupTabs[0]?.id ?? null;
      }
    }

    this.tabs = tabs;
    this.groups = groups;
    this.focusedGroupId = groupIds.has(snapshot.focusedGroupId)
      ? snapshot.focusedGroupId
      : fallbackGroupId;
  }

  importTransferredTab(
    source: ChatTab,
    groupId = this.focusedGroupId,
    targetIndex = this.tabsForGroup(groupId).length,
  ): ChatTab | null {
    if (this.tabs.some((tab) => tab.id === source.id)) return null;
    const group = this.getGroup(groupId) ?? this.focusedGroup;
    const tab: ChatTab = {
      ...source,
      groupId: group.id,
      unread: false,
      fileInput: [...source.fileInput],
    };
    const groupTabs = this.tabsForGroup(group.id);
    const insertAt = Math.max(0, Math.min(targetIndex, groupTabs.length));
    groupTabs.splice(insertAt, 0, tab);
    const tabsByGroup = new SvelteMap(
      this.groups.map((item) => [
        item.id,
        item.id === group.id ? groupTabs : this.tabsForGroup(item.id),
      ]),
    );
    this.tabs = this.groups.flatMap((item) => tabsByGroup.get(item.id) ?? []);
    group.activeTabId = tab.id;
    this.focusedGroupId = group.id;
    return tab;
  }

  get focusedGroup(): ChatTabGroup {
    return (
      this.groups.find((group) => group.id === this.focusedGroupId) ??
      this.groups[0]
    );
  }

  get activeTabId(): string | null {
    return this.focusedGroup.activeTabId;
  }

  set activeTabId(value: string | null) {
    this.focusedGroup.activeTabId = value;
  }

  get activeTab(): ChatTab | undefined {
    return this.tabs.find((tab) => tab.id === this.activeTabId);
  }

  getGroup(groupId: string): ChatTabGroup | undefined {
    return this.groups.find((group) => group.id === groupId);
  }

  tabsForGroup(groupId: string): ChatTab[] {
    return this.tabs.filter((tab) => tab.groupId === groupId);
  }

  activeTabForGroup(groupId: string): ChatTab | undefined {
    const activeTabId = this.getGroup(groupId)?.activeTabId;
    return this.tabs.find((tab) => tab.id === activeTabId);
  }

  focusGroup(groupId: string): void {
    if (this.getGroup(groupId)) this.focusedGroupId = groupId;
  }

  syncActiveTarget(
    characterId: string,
    chatId: string,
    groupId = this.focusedGroupId,
  ): void {
    if (!characterId || !chatId || this.navigating) return;
    const group = this.getGroup(groupId);
    if (!group) return;
    const active = this.activeTabForGroup(groupId);
    if (!active) {
      const tab = this.createTab(characterId, chatId, groupId);
      if (characterId === activeSelection.chaId) {
        void this.loadActiveTargetNames(tab, characterId);
      }
      this.tabs.push(tab);
      group.activeTabId = tab.id;
      return;
    }
    active.characterId = characterId;
    active.chatId = chatId;
    active.unread = false;
    if (characterId === activeSelection.chaId) {
      void this.loadActiveTargetNames(active, characterId);
    }
  }

  /**
   * Fetches display names for a tab targeting the active character/chat.
   * 활성 캐릭터/채팅을 대상으로 하는 탭의 표시 이름을 조회함.
   *
   * @param tab - Tab whose display names should be refreshed. 표시 이름을 갱신할 탭.
   * @param characterId - Character ID currently targeted by the tab. 탭이 대상으로 하는 캐릭터 ID.
   */
  private async loadActiveTargetNames(
    tab: ChatTab,
    characterId: string,
  ): Promise<void> {
    const activeChaId = activeSelection.chaId;
    const activeChatId = activeSelection.chatId;
    if (activeChaId !== characterId || activeChatId !== tab.chatId) return;
    try {
      const sql = await getSqlStorage();
      const [character, chat] = await Promise.all([
        sql.character.read(characterId, "name"),
        sql.chat.read(tab.chatId, "name"),
      ]);
      if (
        tab.characterId !== characterId ||
        tab.chatId !== activeChatId ||
        activeSelection.chatId !== activeChatId
      ) {
        return;
      }
      tab.characterName = character.name;
      tab.chatName = chat.name;
    } catch {
      // Best-effort metadata refresh; IDs remain valid.
    }
  }

  addFromCurrent(groupId = this.focusedGroupId): ChatTab | null {
    const group = this.getGroup(groupId);
    if (!group) return null;

    const active = this.activeTabForGroup(groupId);
    if (active) {
      const tab = this.createTab(active.characterId, active.chatId, groupId);
      tab.characterName = active.characterName;
      tab.chatName = active.chatName;
      this.tabs.push(tab);
      group.activeTabId = tab.id;
      this.focusedGroupId = groupId;
      return tab;
    }

    const chaId = activeSelection.chaId;
    const chatId = activeSelection.chatId;
    if (!chaId || !chatId) {
      return null;
    }
    const tab = this.createTab(chaId, chatId, groupId);
    void this.loadActiveTargetNames(tab, chaId);
    this.tabs.push(tab);
    group.activeTabId = tab.id;
    this.focusedGroupId = groupId;
    return tab;
  }

  openTargetDuplicate(
    characterId: string,
    chatId: string,
    groupId = this.focusedGroupId,
  ): ChatTab {
    const group = this.getGroup(groupId) ?? this.focusedGroup;
    const tab = this.createTab(characterId, chatId, group.id);
    this.tabs.push(tab);
    group.activeTabId = tab.id;
    this.focusedGroupId = group.id;
    return tab;
  }

  openTarget(
    characterId: string,
    chatId: string,
    groupId = this.focusedGroupId,
  ): ChatTab {
    const existing = this.tabs.find(
      (tab) => tab.characterId === characterId && tab.chatId === chatId,
    );
    if (existing) {
      this.focusedGroupId = existing.groupId;
      const group = this.getGroup(existing.groupId);
      if (group) group.activeTabId = existing.id;
      existing.unread = false;
      return existing;
    }
    const group = this.getGroup(groupId) ?? this.focusedGroup;
    const tab = this.createTab(characterId, chatId, group.id);
    this.tabs.push(tab);
    group.activeTabId = tab.id;
    this.focusedGroupId = group.id;
    return tab;
  }

  setActive(tabId: string): ChatTab | null {
    const tab = this.tabs.find((item) => item.id === tabId);
    if (!tab) return null;
    const group = this.getGroup(tab.groupId);
    if (!group) return null;
    this.focusedGroupId = group.id;
    group.activeTabId = tab.id;
    tab.unread = false;
    return tab;
  }

  /**
   * Removes every tab that references a deleted chat and repairs the
   * affected groups (active-tab promotion / empty-group removal), so a
   * deleted chat can never leave a stale tab behind. Call this wherever
   * chats are removed from the store.
   */
  pruneChat(chatId: string): {
    activeChanged: boolean;
    activeTab: ChatTab | null;
  } {
    if (!chatId) {
      return { activeChanged: false, activeTab: this.activeTab ?? null };
    }

    return this.removeTabsMatching((tab) => tab.chatId === chatId);
  }

  /** Removes every tab that references a deleted character. */
  pruneCharacter(characterId: string): {
    activeChanged: boolean;
    activeTab: ChatTab | null;
  } {
    if (!characterId) {
      return { activeChanged: false, activeTab: this.activeTab ?? null };
    }

    return this.removeTabsMatching((tab) => tab.characterId === characterId);
  }

  /**
   * Removes every tab whose character/chat pair no longer exists according
   * to `isValid`. Used by remote synchronization, where deletions can arrive
   * from other devices without a local removal event.
   */
  pruneInvalidTargets(
    isValid: (characterId: string, chatId: string) => boolean,
  ): {
    activeChanged: boolean;
    activeTab: ChatTab | null;
  } {
    return this.removeTabsMatching(
      (tab) => !isValid(tab.characterId, tab.chatId),
    );
  }

  private removeTabsMatching(matches: (tab: ChatTab) => boolean): {
    activeChanged: boolean;
    activeTab: ChatTab | null;
  } {
    const removed = this.tabs.filter(matches);
    if (removed.length === 0) {
      return { activeChanged: false, activeTab: this.activeTab ?? null };
    }

    const removedIds = new SvelteSet(removed.map((tab) => tab.id));
    this.tabs = this.tabs.filter((tab) => !removedIds.has(tab.id));

    let focusedResult: {
      activeChanged: boolean;
      activeTab: ChatTab | null;
    } = { activeChanged: false, activeTab: this.activeTab ?? null };

    for (const groupId of new SvelteSet(removed.map((tab) => tab.groupId))) {
      const result = this.repairGroupAfterRemoval(groupId);
      if (result) focusedResult = result;
    }

    return focusedResult;
  }

  /**
   * Repairs one group after its tabs were removed: drops the group when it
   * became empty, otherwise promotes a replacement active tab.
   * 탭 제거 후 한 그룹을 복구함: 그룹이 비었으면 제거하고, 그렇지 않으면
   * 대체 활성 탭을 승격함.
   */
  private repairGroupAfterRemoval(
    groupId: string,
  ): { activeChanged: boolean; activeTab: ChatTab | null } | null {
    const groupIndex = this.groups.findIndex((group) => group.id === groupId);
    if (groupIndex < 0) return null;
    const group = this.groups[groupIndex];
    const wasFocused = this.focusedGroupId === group.id;
    const remaining = this.tabsForGroup(group.id);

    if (remaining.length === 0) {
      return this.removeEmptyGroup(group, groupIndex, wasFocused);
    }
    return this.promoteReplacementTab(group, wasFocused, remaining);
  }

  /**
   * Removes a group that lost all of its tabs, refocusing the neighbouring
   * group when the removed one was focused.
   * 모든 탭을 잃은 그룹을 제거하고, 제거된 그룹에 포커스가 있었다면 인접
   * 그룹으로 포커스를 옮김.
   */
  private removeEmptyGroup(
    group: ChatTabGroup,
    groupIndex: number,
    wasFocused: boolean,
  ): { activeChanged: boolean; activeTab: ChatTab | null } | null {
    if (this.groups.length > 1) {
      this.groups.splice(groupIndex, 1);
      if (!wasFocused) return null;
      const nextGroup = this.groups[
        Math.min(groupIndex, this.groups.length - 1)
      ];
      this.focusedGroupId = nextGroup.id;
      return {
        activeChanged: true,
        activeTab: this.activeTabForGroup(nextGroup.id) ?? null,
      };
    }

    // The last group survives with no active tab; the pane falls back
    // to the selectedCharID/chatPage selection like before tabs existed.
    group.activeTabId = null;
    if (wasFocused) return { activeChanged: true, activeTab: null };
    return null;
  }

  /**
   * Promotes a remaining tab to active when the group lost its active tab.
   * 그룹이 활성 탭을 잃었을 때 남은 탭을 활성 탭으로 승격함.
   */
  private promoteReplacementTab(
    group: ChatTabGroup,
    wasFocused: boolean,
    remaining: ChatTab[],
  ): { activeChanged: boolean; activeTab: ChatTab | null } | null {
    if (
      group.activeTabId &&
      remaining.some((tab) => tab.id === group.activeTabId)
    ) {
      return null;
    }

    const next = remaining.length > 0 ? remaining[0] : null;
    group.activeTabId = next?.id ?? null;
    if (next) next.unread = false;
    if (wasFocused) return { activeChanged: true, activeTab: next };
    return null;
  }

  detach(tabId: string): {
    activeChanged: boolean;
    activeTab: ChatTab | null;
    becameEmpty: boolean;
  } {
    const tab = this.tabs.find((item) => item.id === tabId);
    if (!tab) {
      return {
        activeChanged: false,
        activeTab: this.activeTab ?? null,
        becameEmpty: this.tabs.length === 0,
      };
    }

    if (this.tabs.length > 1) {
      const result = this.close(tabId);
      return { ...result, becameEmpty: false };
    }

    const group = this.getGroup(tab.groupId) ?? this.focusedGroup;
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    group.activeTabId = null;
    this.groups = [group];
    this.focusedGroupId = group.id;
    return { activeChanged: true, activeTab: null, becameEmpty: true };
  }

  /**
   * Removes the group that just lost its only tab and returns the focus
   * result for the caller.
   * 유일한 탭을 잃은 그룹을 제거하고 호출자를 위한 포커스 결과를 반환함.
   */
  private closeLastTabGroup(
    group: ChatTabGroup,
    wasFocused: boolean,
  ): { activeChanged: boolean; activeTab: ChatTab | null } {
    const index = this.groups.findIndex((item) => item.id === group.id);
    this.groups.splice(index, 1);
    if (!wasFocused) {
      return { activeChanged: false, activeTab: this.activeTab ?? null };
    }
    const nextGroup = this.groups[Math.min(index, this.groups.length - 1)];
    this.focusedGroupId = nextGroup.id;
    return {
      activeChanged: true,
      activeTab: this.activeTabForGroup(nextGroup.id) ?? null,
    };
  }

  /**
   * Elects the next active tab inside a group after the active tab was
   * closed, propagating the focus change to the caller.
   * 활성 탭이 닫힌 후 그룹 내의 다음 활성 탭을 선출하고 포커스 변경을
   * 호출자에게 전달함.
   */
  private electNextActiveInGroup(
    group: ChatTabGroup,
    groupIndex: number,
    wasFocused: boolean,
  ): { activeChanged: boolean; activeTab: ChatTab | null } {
    const remaining = this.tabsForGroup(group.id);
    const next =
      remaining.length > 0
        ? remaining[Math.min(groupIndex, remaining.length - 1)]
        : null;
    group.activeTabId = next?.id ?? null;
    if (next) next.unread = false;
    return {
      activeChanged: wasFocused,
      activeTab: wasFocused ? next : (this.activeTab ?? null),
    };
  }

  /**
   * Builds the "nothing changed" close result with the current active tab.
   * "아무것도 변경되지 않음" close 결과를 현재 활성 탭과 함께 생성함.
   */
  private unchangedCloseResult(): {
    activeChanged: boolean;
    activeTab: ChatTab | null;
  } {
    return { activeChanged: false, activeTab: this.activeTab ?? null };
  }

  close(tabId: string): { activeChanged: boolean; activeTab: ChatTab | null } {
    if (this.tabs.length <= 1) return this.unchangedCloseResult();

    const tab = this.tabs.find((item) => item.id === tabId);
    if (!tab) return this.unchangedCloseResult();
    const group = this.getGroup(tab.groupId);
    if (!group) return this.unchangedCloseResult();
    const groupTabs = this.tabsForGroup(group.id);
    const groupIndex = groupTabs.findIndex((item) => item.id === tabId);
    const wasGroupActive = group.activeTabId === tabId;
    const wasFocused = this.focusedGroupId === group.id;
    this.tabs.splice(this.tabs.indexOf(tab), 1);

    if (groupTabs.length === 1 && this.groups.length > 1) {
      return this.closeLastTabGroup(group, wasFocused);
    }

    if (wasGroupActive) {
      return this.electNextActiveInGroup(group, groupIndex, wasFocused);
    }
    return this.unchangedCloseResult();
  }

  closeOthers(tabId: string): void {
    const tab = this.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    this.tabs = this.tabs.filter(
      (item) => item.groupId !== tab.groupId || item.id === tabId,
    );
    const group = this.getGroup(tab.groupId);
    if (group) group.activeTabId = tab.id;
    tab.unread = false;
  }

  closeToRight(tabId: string): void {
    const tab = this.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    const groupTabs = this.tabsForGroup(tab.groupId);
    const index = groupTabs.findIndex((item) => item.id === tabId);
    const removeIds = new SvelteSet(
      groupTabs.slice(index + 1).map((item) => item.id),
    );
    this.tabs = this.tabs.filter((item) => !removeIds.has(item.id));
  }

  canSplit(): boolean {
    return this.groups.length < MAX_CHAT_GROUPS;
  }

  splitRight(tabId: string): ChatTab | null {
    if (!this.canSplit()) return null;
    const source = this.tabs.find((item) => item.id === tabId);
    if (!source) return null;
    const sourceGroupIndex = this.groups.findIndex(
      (group) => group.id === source.groupId,
    );
    if (sourceGroupIndex < 0) return null;
    const group: ChatTabGroup = { id: createGroupId(), activeTabId: null };
    const copy = this.createTab(
      source.characterId,
      source.chatId,
      group.id,
      source,
    );
    group.activeTabId = copy.id;
    this.groups.splice(sourceGroupIndex + 1, 0, group);
    this.tabs.push(copy);
    this.focusedGroupId = group.id;
    return copy;
  }

  hasAdjacentGroup(groupId: string, direction: -1 | 1): boolean {
    const index = this.groups.findIndex((group) => group.id === groupId);
    return index >= 0 && Boolean(this.groups[index + direction]);
  }

  moveToAdjacentGroup(tabId: string, direction: -1 | 1): ChatTab | null {
    const tab = this.tabs.find((item) => item.id === tabId);
    if (!tab) return null;
    const sourceIndex = this.groups.findIndex(
      (group) => group.id === tab.groupId,
    );
    const targetIndex = sourceIndex + direction;
    const targetGroup: ChatTabGroup | undefined =
      targetIndex >= 0 && targetIndex < this.groups.length
        ? this.groups[targetIndex]
        : undefined;
    if (!targetGroup) return null;
    return this.moveTab(
      tabId,
      targetGroup.id,
      this.tabsForGroup(targetGroup.id).length,
    );
  }

  moveTab(
    tabId: string,
    targetGroupId: string,
    targetIndex: number,
  ): ChatTab | null {
    const tab = this.tabs.find((item) => item.id === tabId);
    const sourceGroup = tab ? this.getGroup(tab.groupId) : undefined;
    const targetGroup = this.getGroup(targetGroupId);
    if (!tab || !sourceGroup || !targetGroup) return null;

    const sourceGroupId = sourceGroup.id;
    const sourceTabs = this.tabsForGroup(sourceGroupId);
    const targetTabs = this.tabsForGroup(targetGroupId).filter(
      (item) => item.id !== tabId,
    );
    const insertAt = Math.max(0, Math.min(targetIndex, targetTabs.length));
    targetTabs.splice(insertAt, 0, tab);

    if (sourceGroupId !== targetGroupId) {
      tab.groupId = targetGroupId;
      tab.unread = false;
      targetGroup.activeTabId = tab.id;
      this.focusedGroupId = targetGroupId;

      if (sourceTabs.length === 1) {
        this.groups.splice(this.groups.indexOf(sourceGroup), 1);
      } else if (sourceGroup.activeTabId === tab.id) {
        sourceGroup.activeTabId =
          sourceTabs.find((item) => item.id !== tab.id)?.id ?? null;
      }
    }

    const tabsByGroup = new SvelteMap(
      this.groups.map((group) => [
        group.id,
        group.id === targetGroupId
          ? targetTabs
          : this.tabsForGroup(group.id).filter((item) => item.id !== tabId),
      ]),
    );
    this.tabs = this.groups.flatMap((group) => tabsByGroup.get(group.id) ?? []);
    return tab;
  }

  saveDraft(
    tabId: string,
    draft: string,
    translatedDraft: string,
    fileInput: string[],
  ): void {
    const tab = this.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    tab.draft = draft;
    tab.translatedDraft = translatedDraft;
    tab.fileInput = [...fileInput];
  }

  markUnread(chatId: string): void {
    if (!chatId || this.isActiveChat(chatId)) return;
    for (const tab of this.tabs) if (tab.chatId === chatId) tab.unread = true;
  }

  isActiveChat(chatId: string): boolean {
    if (!chatId) return false;
    return this.groups.some(
      (group) => this.activeTabForGroup(group.id)?.chatId === chatId,
    );
  }

  private createTab(
    characterId: string,
    chatId: string,
    groupId: string,
    source?: ChatTab,
  ): ChatTab {
    return {
      id: createTabId(),
      groupId,
      characterId,
      chatId,
      unread: false,
      draft: source?.draft ?? "",
      translatedDraft: source?.translatedDraft ?? "",
      fileInput: [...(source?.fileInput ?? [])],
    };
  }
}

export const chatTabsStore = new ChatTabsStore();
let navigationSequence = 0;

type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

interface LocatedCharacter {
  sql: SqlStorage;
  characterIndex: number;
}

/**
 * Locates the tab's character in the SQL catalog, pruning the tab when the
 * character is gone. Returns `null` on lookup failure or missing character.
 * 탭의 캐릭터를 SQL 카탈로그에서 찾고, 캐릭터가 없으면 탭을 정리함.
 * 조회 실패이거나 캐릭터가 없으면 `null`을 반환함.
 */
async function locateTabCharacter(
  tab: ChatTab,
): Promise<LocatedCharacter | null> {
  try {
    const sql = await getSqlStorage();
    const characterCount = await sql.character.count();
    const characters =
      characterCount > 0
        ? await sql.character.list({ offset: 0, limit: characterCount })
        : [];
    const characterIndex = characters.findIndex(
      (character) => character.chaId === tab.characterId,
    );
    if (characterIndex < 0) {
      chatTabsStore.pruneCharacter(tab.characterId);
      return null;
    }
    return { sql, characterIndex };
  } catch (error) {
    console.error("[ChatTabs] Failed to load character list:", error);
    return null;
  }
}

/**
 * Verifies the tab's chat still exists under its character, pruning the tab
 * when it does not.
 * 탭의 채팅이 해당 캐릭터 아래에 아직 존재하는지 확인하고, 없으면 탭을
 * 정리함.
 */
async function verifyTabChat(sql: SqlStorage, tab: ChatTab): Promise<boolean> {
  try {
    const chats = await sql.chat.list(tab.characterId);
    const chatIndex = chats.findIndex((chat) => chat.id === tab.chatId);
    if (chatIndex < 0) {
      chatTabsStore.pruneChat(tab.chatId);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[ChatTabs] Failed to verify chat tab target:", error);
    return false;
  }
}

/**
 * Activates an already-verified tab and guards against concurrent
 * navigation and realtime sync removals.
 * 이미 검증된 탭을 활성화하고 동시 내비게이션과 실시간 동기화 삭제를
 * 방지함.
 */
async function activateVerifiedTab(
  tab: ChatTab,
  characterIndex: number,
): Promise<boolean> {
  const sequence = ++navigationSequence;

  chatTabsStore.navigating = true;
  try {
    chatTabsStore.setActive(tab.id);
    if (activeSelection.chaId !== tab.characterId) {
      const { changeChar } = await import("../character/operations");
      await changeChar(characterIndex, { chatId: tab.chatId });
    }
    if (
      sequence !== navigationSequence ||
      chatTabsStore.activeTabId !== tab.id
    ) {
      return false;
    }
    // Re-verify after changeChar: realtime sync may have removed the chat
    // while the character was activating.
    if (
      activeSelection.chaId !== tab.characterId ||
      activeSelection.chatId !== tab.chatId
    ) {
      if (sequence === navigationSequence) chatTabsStore.pruneChat(tab.chatId);

      return false;
    }
    tab.unread = false;
    return true;
  } finally {
    if (sequence === navigationSequence) chatTabsStore.navigating = false;
  }
}

export async function navigateToChatTab(tabId: string): Promise<boolean> {
  const tab = chatTabsStore.tabs.find((item) => item.id === tabId);
  if (!tab) return false;

  // Validate the target BEFORE activating the tab. Activating first would
  // leave a stale tab (deleted character/chat) as the active one, which
  // deadlocks the chat screen on its "loading chat data" gate.
  const located = await locateTabCharacter(tab);
  if (!located) return false;
  if (!(await verifyTabChat(located.sql, tab))) return false;

  return activateVerifiedTab(tab, located.characterIndex);
}

export async function openChatTargetInTab(
  characterId: string,
  chatId: string,
): Promise<boolean> {
  const tab = chatTabsStore.openTarget(characterId, chatId);
  return navigateToChatTab(tab.id);
}

/**
 * Drops tabs that reference a deleted chat and, when the focused pane's
 * active tab was among them, follows the promoted replacement tab so the
 * selection stays consistent with the tab state.
 */
export function pruneChatTargets(chatId: string): void {
  const result = chatTabsStore.pruneChat(chatId);
  if (result.activeChanged && result.activeTab) {
    void navigateToChatTab(result.activeTab.id);
  }
}

/** Drops tabs that reference a deleted character (same rules as chats). */
export function pruneCharacterTargets(characterId: string): void {
  const result = chatTabsStore.pruneCharacter(characterId);
  if (result.activeChanged && result.activeTab) {
    void navigateToChatTab(result.activeTab.id);
  }
}
