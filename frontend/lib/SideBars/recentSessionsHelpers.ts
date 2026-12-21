import type { Message } from "@risuai/protocol/domain/database.ts";
import type {
  ISqlStorage,
  RecentChat,
  SqlCharacterListItem,
  SqlChatListItem,
} from "@risuai/storage-core/sqlStorage";
import type { ChatFolder } from "@risuai/protocol/domain/database.ts";
import { SvelteMap } from "svelte/reactivity";
import { resolveRecentChatActiveTarget, type RecentChatActiveTarget } from "../../ts/chat/recentChatActivity";
import * as m from "../../paraglide/messages";

/**
 * One recent-session row rendered by the sidebar list.
 * 사이드바 목록에 표시되는 최근 세션 행 하나.
 */
export interface SessionItem {
  charIndex: number;
  chatIndex: number;
  chatId?: string;
  characterName: string;
  characterImage?: string;
  characterId?: string;
  isGroup: boolean;
  chatName: string;
  folderName?: string;
  lastMessageSnippet: string;
  timestamp: number;
  agoText: string;
}

/**
 * Fetched data needed to render recent sessions without further async reads.
 * 추가 비동기 조회 없이 최근 세션을 렌더링하는 데 필요한 조회 데이터.
 */
interface RecentSessionFeed {
  items: SqlCharacterListItem[];
  activeChats: SqlChatListItem[];
  activeTarget: RecentChatActiveTarget | null;
  pinnedChatId: string | undefined;
  rows: RecentChat[];
  folderNamesByChar: SvelteMap<string, SvelteMap<string, string>>;
  activeLastMessage: Message | undefined;
  activeChaId: string | undefined;
  activeChatIdSelection: string | undefined;
}

/**
 * Folder query result paired with its character id.
 * 폴더 조회 결과와 해당 캐릭터 id를 함께 담은 항목.
 */
interface FolderListEntry {
  chaId: string;
  folders: ChatFolder[];
}

/**
 * Context used when mapping a recent chat row to a sidebar item.
 * 최근 채팅 행을 사이드바 항목으로 변환할 때 사용하는 컨텍스트.
 */
interface SessionBuildContext {
  feed: RecentSessionFeed;
  indexById: SvelteMap<string, number>;
  formatAgo: (time: number) => string;
}

/**
 * Context used to map characters into recent-activity inputs.
 * 캐릭터를 최근 활동 입력으로 변환할 때 사용하는 컨텍스트.
 */
interface ActivityContext {
  activeCharacterIndex: number;
  activeChatIndex: number;
  activeChats: SqlChatListItem[];
}

/**
 * Loads chat folders for one character, falling back to an empty list.
 * 한 캐릭터의 채팅 폴더를 불러오며 실패하면 빈 목록으로 대체함.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @param chaId - Character id whose folders are queried. 폴더를 조회할 캐릭터 id.
 * @returns Folder list paired with the character id. 캐릭터 id와 함께 반환되는 폴더 목록.
 */
async function loadFolderList(storage: ISqlStorage, chaId: string): Promise<FolderListEntry> {
  try {
    return { chaId, folders: await storage.chat.folder.list(chaId) };
  } catch {
    return { chaId, folders: [] };
  }
}

/**
 * Builds a folder-id to folder-name lookup map.
 * 폴더 id에서 폴더 이름으로 가는 조회 맵을 만듦.
 *
 * @param folders - Folders belonging to one character. 한 캐릭터에 속한 폴더 목록.
 * @returns Map keyed by folder id containing named folders. 이름이 있는 폴더를 폴더 id로 매핑한 맵.
 */
function toFolderNameMap(folders: readonly ChatFolder[]): SvelteMap<string, string> {
  const byId = new SvelteMap<string, string>();
  for (const folder of folders) {
    if (folder.name) byId.set(folder.id, folder.name);
  }
  return byId;
}

/**
 * Loads folder names for every character referenced by recent rows.
 * 최근 행에서 참조하는 모든 캐릭터의 폴더 이름을 불러옴.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @param rows - Recent chat rows being rendered. 렌더링할 최근 채팅 행 목록.
 * @returns Nested map from character id to folder-name lookup. 캐릭터 id별 폴더 이름 조회 맵.
 */
async function loadFolderNames(
  storage: ISqlStorage,
  rows: readonly RecentChat[],
): Promise<SvelteMap<string, SvelteMap<string, string>>> {
  const folderChaIds = Array.from(
    new Set(
      rows
        .filter((row) => Boolean(row.folderId))
        .map((row) => row.characterId),
    ),
  );
  const folderNamesByChar = new SvelteMap<string, SvelteMap<string, string>>();
  if (folderChaIds.length === 0) return folderNamesByChar;
  const folderLists = await Promise.all(
    folderChaIds.map((chaId) => loadFolderList(storage, chaId)),
  );
  for (const entry of folderLists) {
    folderNamesByChar.set(entry.chaId, toFolderNameMap(entry.folders));
  }
  return folderNamesByChar;
}

/**
 * Converts one character row into recent-activity resolver input.
 * 캐릭터 행 하나를 최근 활동 해석기 입력으로 변환함.
 *
 * @param item - Character list row. 캐릭터 목록 행.
 * @param index - Character position in the list. 목록에서의 캐릭터 위치.
 * @param context - Active selection context. 활성 선택 컨텍스트.
 * @returns Character-like activity input. 캐릭터 유사 활동 입력.
 */
function toActivityCharacter(
  item: SqlCharacterListItem,
  index: number,
  context: ActivityContext,
) {
  const isActive = index === context.activeCharacterIndex;
  return {
    chaId: item.chaId,
    trashTime: item.trashTime ?? undefined,
    lastInteraction: item.lastInteraction ?? undefined,
    chatPage: isActive ? context.activeChatIndex : -1,
    chats: isActive ? context.activeChats : [],
  };
}

/**
 * Fetches all SQL data needed to render the recent-session feed.
 * 최근 세션 피드를 렌더링하는 데 필요한 모든 SQL 데이터를 조회함.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @param activeChaId - Currently selected character id. 현재 선택된 캐릭터 id.
 * @param activeChatIdSelection - Currently selected chat id. 현재 선택된 채팅 id.
 * @returns Fetched feed data for rendering. 렌더링용으로 조회된 피드 데이터.
 */
export async function fetchRecentSessionFeed(
  storage: ISqlStorage,
  activeChaId: string | undefined,
  activeChatIdSelection: string | undefined,
): Promise<RecentSessionFeed> {
  const total = await storage.character.count();
  const items = total > 0
    ? await storage.character.list({ offset: 0, limit: total })
    : [];
  const activeCharacterIndex = activeChaId
    ? items.findIndex((item) => item.chaId === activeChaId)
    : -1;
  const activeChats = activeChaId
    ? await storage.chat.list(activeChaId)
    : [];
  const activeChatIndex = activeChatIdSelection
    ? activeChats.findIndex((chat) => chat.id === activeChatIdSelection)
    : -1;
  // Let the backend pin only the chat that was actually opened so it
  // survives LIMIT. The UI then overlays newer in-memory activity while
  // the lightweight character touch is still waiting to be persisted.
  const activityContext: ActivityContext = {
    activeCharacterIndex,
    activeChatIndex,
    activeChats,
  };
  const activeTarget = resolveRecentChatActiveTarget(
    items.map((item, index) => toActivityCharacter(item, index, activityContext)),
    activeCharacterIndex,
  );
  const pinnedChatId = activeTarget?.chatId;
  const rows = await storage.chat.listRecent(50, pinnedChatId);
  const folderNamesByChar = await loadFolderNames(storage, rows);
  let activeLastMessage: Message | undefined;
  if (activeChatIdSelection) {
    const page = await storage.message.page(activeChatIdSelection, undefined, 1);
    activeLastMessage = page.messages.at(-1);
  }
  return {
    items,
    activeChats,
    activeTarget,
    pinnedChatId,
    rows,
    folderNamesByChar,
    activeLastMessage,
    activeChaId,
    activeChatIdSelection,
  };
}

/**
 * Removes HTML tags in a single character-scanning pass without leaving angle brackets behind.
 * 단일 문자 스캔으로 꺾쇠 괄호를 남기지 않고 HTML 태그를 제거함.
 *
 * @param input - Text that may contain HTML tags. HTML 태그가 포함될 수 있는 텍스트.
 * @returns Text with all tag segments removed. 모든 태그 구간이 제거된 텍스트.
 */
function stripHtmlTags(input: string): string {
  let result = "";
  let inTag = false;
  for (const ch of input) {
    if (ch === "<") {
      inTag = true;
      continue;
    }
    if (ch === ">") {
      inTag = false;
      continue;
    }
    if (!inTag) result += ch;
  }
  return result;
}

/**
 * Strips markdown and HTML noise from a message snippet.
 * 메시지 스니펫에서 마크다운과 HTML 노이즈를 제거함.
 *
 * @param text - Raw message text. 원시 메시지 텍스트.
 * @returns Cleaned single-line snippet. 정리된 한 줄 스니펫.
 */
function cleanSnippet(text: string): string {
  if (!text) return "";
  const withoutMarkdown = text
    .replace(/!\[.*?\]\(.*?\)/g, "")
    .replace(/\[.*?\]\(.*?\)/g, "");
  return stripHtmlTags(withoutMarkdown).replace(/[\r\n\t]+/g, " ").trim();
}

/**
 * Resolves the active local chat row for a recent session row.
 * 최근 세션 행에 해당하는 활성 로컬 채팅 행을 찾음.
 *
 * @param row - Recent chat row. 최근 채팅 행.
 * @param feed - Fetched recent-session feed. 조회된 최근 세션 피드.
 * @returns Matching local chat list item when available. 가능한 경우 일치하는 로컬 채팅 목록 항목.
 */
function resolveLocalChat(
  row: RecentChat,
  feed: RecentSessionFeed,
): SqlChatListItem | undefined {
  if (row.characterId !== feed.activeChaId) return undefined;
  return feed.activeChats.find((chat) => chat.id === row.chatId);
}

/**
 * Resolves the last message for the selected chat row.
 * 선택된 채팅 행의 마지막 메시지를 찾음.
 *
 * @param row - Recent chat row. 최근 채팅 행.
 * @param feed - Fetched recent-session feed. 조회된 최근 세션 피드.
 * @returns Last message when this row is the selected chat. 이 행이 선택된 채팅일 때의 마지막 메시지.
 */
function resolveLocalLastMessage(
  row: RecentChat,
  feed: RecentSessionFeed,
): Message | undefined {
  if (row.chatId !== feed.activeChatIdSelection) return undefined;
  return feed.activeLastMessage;
}

/**
 * Computes the effective recent timestamp for a session row.
 * 세션 행의 실효 최근 타임스탬프를 계산함.
 *
 * @param row - Recent chat row. 최근 채팅 행.
 * @param localChat - Matching local chat row if any. 일치하는 로컬 채팅 행(있을 경우).
 * @param localLastMessage - Last message for the selected chat if any. 선택된 채팅의 마지막 메시지(있을 경우).
 * @param feed - Fetched recent-session feed. 조회된 최근 세션 피드.
 * @returns Timestamp used for sorting and labels. 정렬과 라벨에 사용할 타임스탬프.
 */
function resolveSessionTimestamp(
  row: RecentChat,
  localChat: SqlChatListItem | undefined,
  localLastMessage: Message | undefined,
  feed: RecentSessionFeed,
): number {
  const ownTimestamp = Math.max(
    row.lastDate ?? 0,
    localChat?.lastDate ?? 0,
    localLastMessage?.time ?? 0,
  );
  if (row.chatId !== feed.pinnedChatId) return ownTimestamp;
  return Math.max(ownTimestamp, feed.activeTarget?.timestamp ?? 0);
}

/**
 * Resolves the display name for a recent session character.
 * 최근 세션 캐릭터의 표시 이름을 결정함.
 *
 * @param row - Recent chat row. 최근 채팅 행.
 * @param listItem - Character list item for the row if found. 발견된 행의 캐릭터 목록 항목.
 * @returns Character display name. 캐릭터 표시 이름.
 */
function resolveCharacterName(
  row: RecentChat,
  listItem: SqlCharacterListItem | undefined,
): string {
  if (row.characterName) return row.characterName;
  if (listItem?.name) return listItem.name;
  return "Unknown";
}

/**
 * Resolves the display name for a recent chat.
 * 최근 채팅의 표시 이름을 결정함.
 *
 * @param row - Recent chat row. 최근 채팅 행.
 * @returns Chat display name. 채팅 표시 이름.
 */
function resolveChatName(row: RecentChat): string {
  if (row.chatName) return row.chatName;
  return `${m.Chat()} ${row.chatPosition + 1}`;
}

/**
 * Resolves the avatar source for a recent session character.
 * 최근 세션 캐릭터의 아바타 소스를 결정함.
 *
 * @param row - Recent chat row. 최근 채팅 행.
 * @param listItem - Character list item for the row if found. 발견된 행의 캐릭터 목록 항목.
 * @returns Character image location if available. 가능한 경우 캐릭터 이미지 위치.
 */
function resolveCharacterImage(
  row: RecentChat,
  listItem: SqlCharacterListItem | undefined,
): string | undefined {
  if (row.characterImage) return row.characterImage;
  if (listItem?.image) return listItem.image;
  return undefined;
}

/**
 * Resolves the folder name for a recent session row.
 * 최근 세션 행의 폴더 이름을 결정함.
 *
 * @param row - Recent chat row. 최근 채팅 행.
 * @param folderNamesByChar - Nested folder lookup by character id. 캐릭터 id별 중첩 폴더 조회 맵.
 * @returns Folder display name if available. 가능한 경우 폴더 표시 이름.
 */
function resolveSessionFolderName(
  row: RecentChat,
  folderNamesByChar: SvelteMap<string, SvelteMap<string, string>>,
): string | undefined {
  if (!row.folderId) return undefined;
  return folderNamesByChar.get(row.characterId)?.get(row.folderId);
}

/**
 * Maps one recent chat row to a render-ready sidebar item.
 * 최근 채팅 행 하나를 렌더링 가능한 사이드바 항목으로 변환함.
 *
 * @param row - Recent chat row. 최근 채팅 행.
 * @param context - Row mapping context. 행 변환 컨텍스트.
 * @returns Render-ready session item. 렌더링 가능한 세션 항목.
 */
function buildSessionItem(row: RecentChat, context: SessionBuildContext): SessionItem {
  const { feed, indexById, formatAgo } = context;
  const charIndex = indexById.get(row.characterId);
  const listItem = charIndex === undefined ? undefined : feed.items[charIndex];
  const localChat = resolveLocalChat(row, feed);
  const localLastMessage = resolveLocalLastMessage(row, feed);
  const timestamp = resolveSessionTimestamp(row, localChat, localLastMessage, feed);
  const lastMessageSnippet = cleanSnippet(
    localLastMessage ? localLastMessage.data : row.lastMessage,
  );
  return {
    charIndex: charIndex ?? -1,
    chatIndex: row.chatPosition,
    chatId: row.chatId,
    characterName: resolveCharacterName(row, listItem),
    characterImage: resolveCharacterImage(row, listItem),
    characterId: row.characterId,
    isGroup: row.characterType === "group",
    chatName: resolveChatName(row),
    folderName: resolveSessionFolderName(row, feed.folderNamesByChar),
    lastMessageSnippet,
    timestamp,
    agoText: formatAgo(timestamp),
  };
}

/**
 * Maps fetched feed rows into sorted recent-session items.
 * 조회된 피드 행을 정렬된 최근 세션 항목으로 변환함.
 *
 * @param feed - Fetched recent-session feed. 조회된 최근 세션 피드.
 * @param formatAgo - Relative-time formatter. 상대 시간 포맷터.
 * @returns Sorted session items for display. 표시용 정렬된 세션 항목.
 */
export function buildRecentSessionItems(
  feed: RecentSessionFeed,
  formatAgo: (time: number) => string,
): SessionItem[] {
  const indexById = new SvelteMap<string, number>(
    feed.items.map((character, index): [string, number] => [character.chaId, index]),
  );
  const context: SessionBuildContext = { feed, indexById, formatAgo };
  const sessions = feed.rows.map((row) => buildSessionItem(row, context));
  sessions.sort((a, b) => b.timestamp - a.timestamp);
  return sessions;
}
