import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import { get } from "svelte/store";
import { isTauri } from "../core/platform";
import { displayController } from "../chatRender";
import {
  MobileGUI,
  MobileSideBar,
  SettingsMenuIndex,
  openMobileSettingsPage,
  selectedCharID,
  settingsOpen,
} from "../core/stores.svelte";
import {
  MAIN_CHAT_WORKSPACE_WINDOW_ID,
  type ChatWorkspaceSnapshot,
} from "../chat/chatWorkspace";
import {
  getCurrentChatWorkspaceWindowId,
  getTauriChatWindowManager,
} from "./tauriChatWindows";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { getSqlRuntime } from "../storage/sql/sqlRuntime";

export const TAURI_APP_MENU_EVENT = "risu://app-menu";
export const TAURI_APP_MENU_ACTIVATE_TAB_EVENT = "risu://app-menu-activate-tab";
export const TAURI_APP_MENU_WORKSPACE_REFRESH_EVENT =
  "risu:workspace-menu-refresh";
const RECENT_MENU_LIMIT = 12;

export type TauriAppMenuCommand =
  | "risu.bots.settings"
  | "risu.bots.personas"
  | "risu.bots.lorebook"
  | "risu.bots.prompts"
  | "risu.modules.settings"
  | "risu.modules.plugins"
  | "risu.tools.settings"
  | "risu.tools.advanced"
  | "risu.tools.hotkeys"
  | "risu.tools.account-files";

export interface TauriAppMenuEntry {
  id: string;
  label: string;
}

export interface TauriNavigationMenuModel {
  openTabs: TauriAppMenuEntry[];
  recentChats: TauriAppMenuEntry[];
  recentBots: TauriAppMenuEntry[];
}

export interface TauriRecentChatMenuSource {
  characterId: string;
  characterName: string;
  chatId: string;
  chatName: string;
  timestamp: number;
}

export interface TauriMenuCharacterSource {
  chaId: string;
  name?: string;
  trashTime?: number;
  lastInteraction?: number;
  chatPage?: number;
  chats?: Array<{
    id?: string;
    name?: string;
    lastDate?: number;
    message?: Array<{ time?: number }>;
  }>;
}

export type TauriNavigationCommand =
  | { kind: "tab"; windowId: string; tabId: string }
  | { kind: "chat"; characterId: string; chatId: string }
  | { kind: "bot"; characterId: string };

function encodeCommandPart(value: string): string {
  return encodeURIComponent(value);
}

function decodeCommandPart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function parseTabCommand(
  parts: string[],
): TauriNavigationCommand | null {
  if (parts[0] !== "risu.nav.tab" || parts.length !== 3) return null;
  const windowId = decodeCommandPart(parts[1]);
  const tabId = decodeCommandPart(parts[2]);
  return windowId && tabId ? { kind: "tab", windowId, tabId } : null;
}

function parseChatCommand(
  parts: string[],
): TauriNavigationCommand | null {
  if (parts[0] !== "risu.nav.chat" || parts.length !== 3) return null;
  const characterId = decodeCommandPart(parts[1]);
  const chatId = decodeCommandPart(parts[2]);
  return characterId && chatId
    ? { kind: "chat", characterId, chatId }
    : null;
}

function parseBotCommand(parts: string[]): TauriNavigationCommand | null {
  if (parts[0] !== "risu.nav.bot" || parts.length !== 2) return null;
  const characterId = decodeCommandPart(parts[1]);
  return characterId ? { kind: "bot", characterId } : null;
}

export function parseTauriNavigationCommand(
  command: string,
): TauriNavigationCommand | null {
  const parts = command.split(":");
  return (
    parseTabCommand(parts) ?? parseChatCommand(parts) ?? parseBotCommand(parts)
  );
}

function characterRecency(character: TauriMenuCharacterSource): number {
  let recent = character.lastInteraction ?? 0;
  for (const chat of character.chats ?? []) {
    recent = Math.max(recent, chat.lastDate ?? chat.message?.at(-1)?.time ?? 0);
  }

  return recent;
}

function collectDuplicateTargets(
  workspace: ChatWorkspaceSnapshot,
): Map<string, number> {
  const duplicateTargets = new Map<string, number>();
  for (const window of workspace.windows) {
    for (const tab of window.tabs.tabs) {
      const key = `${tab.characterId}\u0000${tab.chatId}`;
      duplicateTargets.set(key, (duplicateTargets.get(key) ?? 0) + 1);
    }
  }
  return duplicateTargets;
}

interface TabLabelSources {
  characterById: Map<string, TauriMenuCharacterSource>;
  duplicateTargets: Map<string, number>;
}

function findChatIndex(
  character: TauriMenuCharacterSource | undefined,
  chatId: string,
): number {
  if (!character || !character.chats) return -1;
  return character.chats.findIndex((chat) => chat.id === chatId);
}

function chatNameFor(
  chat: { name?: string } | undefined,
  chatIndex: number,
): string {
  if (chat?.name) return chat.name;
  return chatIndex >= 0 ? `Chat ${chatIndex + 1}` : "Chat";
}

function tabLabelFor(
  tab: { characterId: string; chatId: string },
  sources: TabLabelSources,
  windowLabel: string,
): string {
  const character = sources.characterById.get(tab.characterId);
  const chatIndex = findChatIndex(character, tab.chatId);
  const chat =
    chatIndex >= 0 && character?.chats
      ? character.chats[chatIndex]
      : undefined;
  const label = `${character?.name || "Unknown Bot"} — ${chatNameFor(chat, chatIndex)}`;
  const targetKey = `${tab.characterId}\u0000${tab.chatId}`;
  const duplicated = (sources.duplicateTargets.get(targetKey) ?? 0) > 1;
  return duplicated ? `${label} (${windowLabel})` : label;
}

export function buildTauriNavigationMenuModel(
  workspace: ChatWorkspaceSnapshot,
  characters: readonly TauriMenuCharacterSource[],
  recentChats: readonly TauriRecentChatMenuSource[],
  recentLimit = RECENT_MENU_LIMIT,
): TauriNavigationMenuModel {
  const characterById = new Map(
    characters.map((character) => [character.chaId, character]),
  );
  const duplicateTargets = collectDuplicateTargets(workspace);
  const sources: TabLabelSources = { characterById, duplicateTargets };

  const auxiliaryIds = workspace.windows
    .filter((window) => window.id !== MAIN_CHAT_WORKSPACE_WINDOW_ID)
    .map((window) => window.id);
  const openTabs: TauriAppMenuEntry[] = [];
  for (const window of workspace.windows) {
    const windowLabel =
      window.id === MAIN_CHAT_WORKSPACE_WINDOW_ID
        ? "Main"
        : `Window ${auxiliaryIds.indexOf(window.id) + 2}`;
    for (const tab of window.tabs.tabs) {
      openTabs.push({
        id: `risu.nav.tab:${encodeCommandPart(window.id)}:${encodeCommandPart(tab.id)}`,
        label: tabLabelFor(tab, sources, windowLabel),
      });
    }
  }

  const boundedRecentChats = recentChats
    .slice(0, Math.max(0, recentLimit))
    .map((chat) => ({
      id: `risu.nav.chat:${encodeCommandPart(chat.characterId)}:${encodeCommandPart(chat.chatId)}`,
      label: `${chat.characterName || "Unknown Bot"} — ${chat.chatName || "Chat"}`,
    }));

  const recentBots = characters
    .filter((character) => character.chaId && !character.trashTime)
    .map((character) => ({ character, timestamp: characterRecency(character) }))
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, Math.max(0, recentLimit))
    .map(({ character }) => ({
      id: `risu.nav.bot:${encodeCommandPart(character.chaId)}`,
      label: character.name || "Unknown Bot",
    }));

  return { openTabs, recentChats: boundedRecentChats, recentBots };
}

/** Settings menu index per app-menu command; missing commands map to null. */
const SETTINGS_INDEX_BY_COMMAND: ReadonlyMap<string, number> = new Map([
  ["risu.bots.settings", 1],
  ["risu.tools.settings", 1],
  ["risu.bots.personas", 12],
  ["risu.bots.lorebook", 8],
  ["risu.bots.prompts", 13],
  ["risu.modules.settings", 14],
  ["risu.modules.plugins", 4],
  ["risu.tools.advanced", 6],
  ["risu.tools.hotkeys", 15],
  ["risu.tools.account-files", 0],
]);

export function settingsIndexForTauriAppMenuCommand(
  command: string,
): number | null {
  return SETTINGS_INDEX_BY_COMMAND.get(command) ?? null;
}

function openSettingsMenuCommand(command: string): boolean {
  const menuIndex = settingsIndexForTauriAppMenuCommand(command);
  if (menuIndex === null) return false;
  if (get(MobileGUI)) {
    openMobileSettingsPage(menuIndex, get(selectedCharID), get(MobileSideBar));
  } else {
    SettingsMenuIndex.set(menuIndex);
    settingsOpen.set(true);
  }
  return true;
}

async function activateWorkspaceTab(
  windowId: string,
  tabId: string,
): Promise<boolean> {
  if (windowId === MAIN_CHAT_WORKSPACE_WINDOW_ID) {
    const { navigateToChatTab } = await import("../chat/chatTabs.svelte");
    settingsOpen.set(false);
    return navigateToChatTab(tabId);
  }
  const [{ getAllWebviewWindows }, { getCurrentWebviewWindow }] =
    await Promise.all([
      import("@tauri-apps/api/webviewWindow"),
      import("@tauri-apps/api/webviewWindow"),
    ]);
  const target = (await getAllWebviewWindows()).find(
    (window) => window.label === windowId,
  );
  if (!target) return false;
  await target.setFocus();
  await getCurrentWebviewWindow().emitTo(
    windowId,
    TAURI_APP_MENU_ACTIVATE_TAB_EVENT,
    tabId,
  );
  return true;
}

async function openRecentChat(
  characterId: string,
  chatId: string,
): Promise<boolean> {
  settingsOpen.set(false);
  const { openChatTargetInTab } = await import("../chat/chatTabs.svelte");
  return openChatTargetInTab(characterId, chatId);
}

async function openRecentBot(characterId: string): Promise<boolean> {
  const sql = await getSqlStorage();
  try {
    await sql.character.read(characterId, "name");
  } catch {
    return false;
  }
  let chatId: string | null = null;
  if (characterId === activeSelection.chaId) {
    chatId = activeSelection.chatId;
  }
  if (!chatId) {
    try {
      const chats = await sql.chat.list(characterId, { offset: 0, limit: 1 });
      chatId = chats[0]?.id ?? null;
    } catch {
      chatId = null;
    }
  }
  if (!chatId) return false;
  return openRecentChat(characterId, chatId);
}

export async function openTauriAppMenuCommand(
  command: string,
): Promise<boolean> {
  const navigation = parseTauriNavigationCommand(command);
  if (navigation?.kind === "tab") {
    return activateWorkspaceTab(navigation.windowId, navigation.tabId);
  }
  if (navigation?.kind === "chat") {
    return openRecentChat(navigation.characterId, navigation.chatId);
  }
  if (navigation?.kind === "bot") return openRecentBot(navigation.characterId);
  return openSettingsMenuCommand(command);
}

async function localRecentChats(
  limit: number,
): Promise<TauriRecentChatMenuSource[]> {
  try {
    const sql = await getSqlStorage();
    const rows = await sql.chat.listRecent(
      limit,
      activeSelection.chatId ?? undefined,
    );
    return rows.map((row) => ({
      characterId: row.characterId,
      characterName: row.characterName || "Unknown Bot",
      chatId: row.chatId,
      chatName: row.chatName || `Chat ${row.chatPosition + 1}`,
      timestamp: row.lastDate ?? 0,
    }));
  } catch (error) {
    console.warn("[TauriAppMenu] Local recent chat query failed", error);
    return [];
  }
}

async function loadRecentChats(
  limit: number,
): Promise<TauriRecentChatMenuSource[]> {
  const storage = getSqlRuntime().storage;
  if (!storage?.chat.listRecent) return localRecentChats(limit);
  const activeChatId = activeSelection.chatId ?? undefined;
  try {
    const rows = await storage.chat.listRecent(limit, activeChatId);
    return rows.map((row) => ({
      characterId: row.characterId,
      characterName: row.characterName || "Unknown Bot",
      chatId: row.chatId,
      chatName: row.chatName || `Chat ${row.chatPosition + 1}`,
      timestamp: row.lastDate ?? 0,
    }));
  } catch (error) {
    console.warn("[TauriAppMenu] Recent chat query failed", error);
    return localRecentChats(limit);
  }
}

/**
 * Builds lightweight character menu sources from the resident list, enriched
 * with the active character's chat summaries for recency and tab labels.
 */
async function menuCharacterSources(): Promise<TauriMenuCharacterSource[]> {
  const sql = await getSqlStorage();
  const count = await sql.character.count();
  if (count === 0) return [];
  const items = await sql.character.list({ offset: 0, limit: count });
  const activeChaId = activeSelection.chaId;
  const activeChats =
    activeChaId && items.some((item) => item.chaId === activeChaId)
      ? await sql.chat.list(activeChaId)
      : [];
  return items.map((item) => {
    const source: TauriMenuCharacterSource = {
      chaId: item.chaId,
      name: item.name,
      lastInteraction: item.lastInteraction ?? undefined,
    };
    if (activeChaId === item.chaId) {
      source.chats = activeChats.map((chat) => ({
        id: chat.id,
        name: chat.name,
        lastDate: chat.lastDate,
      }));
    }
    return source;
  });
}

let lastNavigationMenuSignature = "";
let navigationRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let navigationRefreshSequence = 0;

export async function refreshTauriNavigationMenu(): Promise<void> {
  if (
    !isTauri ||
    getCurrentChatWorkspaceWindowId() !== MAIN_CHAT_WORKSPACE_WINDOW_ID
  ) {
    return;
  }
  const sequence = ++navigationRefreshSequence;
  const recentChats = await loadRecentChats(RECENT_MENU_LIMIT);
  if (sequence !== navigationRefreshSequence) return;
  const model = buildTauriNavigationMenuModel(
    getTauriChatWindowManager().snapshot(),
    await menuCharacterSources(),
    recentChats,
  );
  const signature = JSON.stringify(model);
  if (signature === lastNavigationMenuSignature) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("update_app_navigation_menu", { model });
  lastNavigationMenuSignature = signature;
}

export function scheduleTauriNavigationMenuRefresh(delayMs = 80): void {
  if (
    !isTauri ||
    getCurrentChatWorkspaceWindowId() !== MAIN_CHAT_WORKSPACE_WINDOW_ID
  ) {
    return;
  }
  if (navigationRefreshTimer) clearTimeout(navigationRefreshTimer);
  navigationRefreshTimer = setTimeout(() => {
    navigationRefreshTimer = null;
    void refreshTauriNavigationMenu().catch(
      onBoundaryError((error) => {
        console.warn("[TauriAppMenu] Failed to refresh navigation menu", error);
      }),
    );
  }, delayMs);
}

let activateTabCleanup: (() => void) | null = null;
let mainAppMenuCleanup: (() => void) | null = null;
let mainRefreshSubscriptionsReady = false;

export async function initializeTauriAppMenu(): Promise<void> {
  if (!isTauri) return;
  const { getCurrentWebviewWindow } =
    await import("@tauri-apps/api/webviewWindow");
  const current = getCurrentWebviewWindow();

  if (!activateTabCleanup) {
    activateTabCleanup = await current.listen<string>(
      TAURI_APP_MENU_ACTIVATE_TAB_EVENT,
      (event) => {
        void import("../chat/chatTabs.svelte").then(({ navigateToChatTab }) =>
          navigateToChatTab(event.payload),
        );
      },
    );
  }

  if (getCurrentChatWorkspaceWindowId() !== MAIN_CHAT_WORKSPACE_WINDOW_ID) {
    return;
  }
  if (!mainAppMenuCleanup) {
    mainAppMenuCleanup = await current.listen<string>(
      TAURI_APP_MENU_EVENT,
      (event) => {
        void openTauriAppMenuCommand(event.payload).then((handled) => {
          if (!handled) {
            console.warn("[TauriAppMenu] Unknown menu command", event.payload);
          }
        });
      },
    );
  }

  if (!mainRefreshSubscriptionsReady) {
    mainRefreshSubscriptionsReady = true;
    displayController.onReload(() => scheduleTauriNavigationMenuRefresh());
    window.addEventListener(TAURI_APP_MENU_WORKSPACE_REFRESH_EVENT, () => {
      scheduleTauriNavigationMenuRefresh();
    });
  }
  scheduleTauriNavigationMenuRefresh(0);
}
