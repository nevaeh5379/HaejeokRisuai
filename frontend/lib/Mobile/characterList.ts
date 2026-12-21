import type { SqlCharacterListItem } from "@risuai/storage-core/sqlStorage";
import { getSafeNavigatorLanguages } from "src/ts/util/locale";

export type CharacterSortMode = "recent" | "name" | "chats" | "newest";

export type MobileCharacterListItem = SqlCharacterListItem & {
  tags: string[];
  createdTime?: number;
};

export type FilteredCharacter = {
  c: MobileCharacterListItem;
  i: number;
  name: string;
  image: string;
  chats: number;
  interaction: number;
  agoText: string;
  tags: string[];
  isGroup: boolean;
  folderId?: string;
};

export type CharacterFilterOptions = {
  items: readonly MobileCharacterListItem[];
  showTrash: boolean;
  selectedTag: string;
  selectedFolderId: string;
  normalizedSearch: string;
  sortMode: CharacterSortMode;
  folderByCharId: ReadonlyMap<string, string>;
};

const agoFormatter = new Intl.RelativeTimeFormat(getSafeNavigatorLanguages(), {
  style: "short",
});

/**
 * Normalizes a character search string by removing spaces and lowercasing it.
 * 캐릭터 검색 문자열에서 공백을 제거하고 소문자로 정규화합니다.
 *
 * @param value - Raw search string. 원본 검색 문자열입니다.
 * @returns Normalized search string. 정규화된 검색 문자열입니다.
 */
export function normalizeCharacterSearch(value: string): string {
  return value.replace(/ /g, "").toLocaleLowerCase();
}

/**
 * Formats a timestamp as a relative time label for character rows.
 * 캐릭터 행 표시용으로 타임스탬프를 상대 시간 라벨로 변환합니다.
 *
 * @param time - Timestamp in milliseconds. 밀리초 단위 타임스탬프입니다.
 * @returns Relative time label or `Unknown`. 상대 시간 라벨 또는 `Unknown`입니다.
 */
export function formatCharacterAgo(time: number): string {
  if (!time || time === 0) return "Unknown";
  const diff = Date.now() - time;
  if (diff < 60000) return "Just now";
  if (diff < 3600000) {
    const min = Math.floor(diff / 60000);
    return agoFormatter.format(-min, "minute");
  }
  if (diff < 86400000) {
    const hour = Math.floor(diff / 3600000);
    return agoFormatter.format(-hour, "hour");
  }
  if (diff < 604800000) {
    const day = Math.floor(diff / 86400000);
    return agoFormatter.format(-day, "day");
  }
  if (diff < 2592000000) {
    const week = Math.floor(diff / 604800000);
    return agoFormatter.format(-week, "week");
  }
  if (diff < 31536000000) {
    const month = Math.floor(diff / 2592000000);
    return agoFormatter.format(-month, "month");
  }
  const year = Math.floor(diff / 31536000000);
  return agoFormatter.format(-year, "year");
}

/**
 * Collects unique non-deleted character tags in locale-sorted order.
 * 삭제되지 않은 캐릭터의 고유 태그를 로케일 순으로 수집합니다.
 *
 * @param items - Character list items. 캐릭터 목록 항목입니다.
 * @returns Sorted unique tag list. 정렬된 고유 태그 목록입니다.
 */
export function collectAvailableTags(
  items: readonly MobileCharacterListItem[],
): string[] {
  const tags: string[] = [];
  for (const item of items) {
    if (item.trashTime) continue;
    for (const tag of item.tags) {
      if (typeof tag !== "string") continue;
      const trimmed = tag.trim();
      if (!trimmed || tags.includes(trimmed)) continue;
      tags.push(trimmed);
    }
  }
  return tags.sort((a, b) => a.localeCompare(b));
}

/**
 * Checks whether a character belongs to the active trash mode.
 * 캐릭터가 현재 휴지통 모드에 속하는지 확인합니다.
 *
 * @param char - Character list item. 캐릭터 목록 항목입니다.
 * @param showTrash - Whether trash mode is active. 휴지통 모드 활성 여부입니다.
 * @returns True when the character matches the mode. 모드와 일치하면 true입니다.
 */
function matchesTrashMode(
  char: MobileCharacterListItem,
  showTrash: boolean,
): boolean {
  const isTrash = Boolean(char.trashTime);
  return showTrash ? isTrash : !isTrash;
}

/**
 * Checks whether a character tag list matches the selected tag.
 * 캐릭터 태그 목록이 선택된 태그와 일치하는지 확인합니다.
 *
 * @param tags - Character tags. 캐릭터 태그 목록입니다.
 * @param selectedTag - Selected tag filter. 선택된 태그 필터입니다.
 * @returns True when the tag filter passes. 태그 필터를 통과하면 true입니다.
 */
function matchesTagFilter(tags: readonly string[], selectedTag: string): boolean {
  if (!selectedTag) return true;
  const target = selectedTag.toLowerCase();
  return tags.some((tag) => tag.toLowerCase() === target);
}

/**
 * Checks whether a character folder matches the selected folder filter.
 * 캐릭터 폴더가 선택된 폴더 필터와 일치하는지 확인합니다.
 *
 * @param folderId - Character folder identifier when assigned. 배정된 캐릭터 폴더 식별자입니다.
 * @param selectedFolderId - Selected folder filter. 선택된 폴더 필터입니다.
 * @returns True when the folder filter passes. 폴더 필터를 통과하면 true입니다.
 */
function matchesFolderFilter(
  folderId: string | undefined,
  selectedFolderId: string,
): boolean {
  if (selectedFolderId === "all") return true;
  if (selectedFolderId === "none") return !folderId;
  return folderId === selectedFolderId;
}

/**
 * Checks whether a character name matches the normalized search string.
 * 캐릭터 이름이 정규화된 검색 문자열과 일치하는지 확인합니다.
 *
 * @param name - Character display name. 캐릭터 표시 이름입니다.
 * @param normalizedSearch - Normalized search query. 정규화된 검색어입니다.
 * @returns True when the search filter passes. 검색 필터를 통과하면 true입니다.
 */
function matchesSearchFilter(name: string, normalizedSearch: string): boolean {
  if (!normalizedSearch) return true;
  return normalizeCharacterSearch(name).includes(normalizedSearch);
}

/**
 * Compares two filtered characters for recent-activity ordering.
 * 최근 활동 순 정렬을 위해 필터링된 두 캐릭터를 비교합니다.
 *
 * @param a - First character entry. 첫 번째 캐릭터 항목입니다.
 * @param b - Second character entry. 두 번째 캐릭터 항목입니다.
 * @returns Sort comparison value. 정렬 비교 값입니다.
 */
function compareRecentCharacters(
  a: FilteredCharacter,
  b: FilteredCharacter,
): number {
  if (a.interaction === b.interaction) {
    return a.name.localeCompare(b.name);
  }
  return b.interaction - a.interaction;
}

/**
 * Compares two filtered characters according to the active sort mode.
 * 현재 정렬 모드에 따라 필터링된 두 캐릭터를 비교합니다.
 *
 * @param a - First character entry. 첫 번째 캐릭터 항목입니다.
 * @param b - Second character entry. 두 번째 캐릭터 항목입니다.
 * @param sortMode - Active sort mode. 현재 정렬 모드입니다.
 * @returns Sort comparison value. 정렬 비교 값입니다.
 */
function compareFilteredCharacters(
  a: FilteredCharacter,
  b: FilteredCharacter,
  sortMode: CharacterSortMode,
): number {
  switch (sortMode) {
    case "name":
      return a.name.localeCompare(b.name);
    case "chats":
      return b.chats - a.chats;
    case "newest":
      return (b.c.createdTime || b.i) - (a.c.createdTime || a.i);
    default:
      return compareRecentCharacters(a, b);
  }
}

/**
 * Builds the filtered and sorted character list for the mobile grid/list views.
 * 모바일 그리드/목록 보기용으로 필터링 및 정렬된 캐릭터 목록을 생성합니다.
 *
 * @param options - Current filters and sort mode. 현재 필터와 정렬 모드입니다.
 * @returns Filtered and sorted character entries. 필터링 및 정렬된 캐릭터 항목입니다.
 */
export function buildFilteredCharacters(
  options: CharacterFilterOptions,
): FilteredCharacter[] {
  const {
    items,
    showTrash,
    selectedTag,
    selectedFolderId,
    normalizedSearch,
    sortMode,
    folderByCharId,
  } = options;
  const result: FilteredCharacter[] = [];

  for (let i = 0; i < items.length; i++) {
    const c = items[i];
    if (!matchesTrashMode(c, showTrash)) continue;

    const charTags = c.tags;
    if (!matchesTagFilter(charTags, selectedTag)) continue;

    const folderId = folderByCharId.get(c.chaId);
    if (!matchesFolderFilter(folderId, selectedFolderId)) continue;

    const charName = c.name || "Unnamed";
    if (!matchesSearchFilter(charName, normalizedSearch)) continue;

    result.push({
      c,
      i,
      name: charName,
      image: c.image ?? "",
      chats: 0,
      interaction: c.lastInteraction || 0,
      agoText: formatCharacterAgo(c.lastInteraction || 0),
      tags: charTags,
      isGroup: c.type === "group",
      folderId,
    });
  }

  result.sort((a, b) => compareFilteredCharacters(a, b, sortMode));

  return result;
}
