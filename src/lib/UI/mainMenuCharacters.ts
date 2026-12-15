import type { folder } from "src/ts/storage/database/schema";

export type MainMenuCharacterEntry<T> = {
  char: T;
  index: number;
  matchScore: number;
};

export type MainMenuFolderEntry<T> = {
  type: "folder";
  id: string;
  name: string;
  color: string;
  imgFile?: string;
  items: MainMenuCharacterEntry<T>[];
};

export type MainMenuDisplayItem<T> =
  | ({ type: "character" } & MainMenuCharacterEntry<T>)
  | MainMenuFolderEntry<T>;

export function indexMainMenuCharacters<
  T extends { trashTime?: number | null },
>(characters: readonly T[]): MainMenuCharacterEntry<T>[] {
  const entries: MainMenuCharacterEntry<T>[] = [];

  for (let index = 0; index < characters.length; index++) {
    const char = characters[index];
    if (char.trashTime) continue;
    entries.push({ char, index, matchScore: 0 });
  }

  return entries;
}

type OrderableCharacter = {
  chaId: string;
  trashTime?: number | null;
};

function buildCharacterLookup<T extends OrderableCharacter>(
  characters: readonly T[],
): Map<string, MainMenuCharacterEntry<T>> {
  const lookup = new Map<string, MainMenuCharacterEntry<T>>();
  for (let index = 0; index < characters.length; index++) {
    const char = characters[index];
    if (char.trashTime) continue;
    if (!lookup.has(char.chaId)) {
      lookup.set(char.chaId, { char, index, matchScore: 0 });
    }
  }
  return lookup;
}

export function buildSidebarOrderedMainMenuItems<
  T extends OrderableCharacter,
>(
  characters: readonly T[],
  characterOrder: readonly (string | folder)[] = [],
  options?: {
    includePredicate?: (char: T) => boolean;
  },
): MainMenuDisplayItem<T>[] {
  const lookup = buildCharacterLookup(characters);
  const seen = new Set<string>();
  const items: MainMenuDisplayItem<T>[] = [];
  const include = options?.includePredicate;

  for (const orderItem of characterOrder) {
    if (typeof orderItem === "string") {
      if (seen.has(orderItem)) continue;
      const entry = lookup.get(orderItem);
      if (!entry) continue;
      seen.add(orderItem);
      if (include && !include(entry.char)) continue;
      items.push({ type: "character", ...entry });
    } else if (orderItem && Array.isArray(orderItem.data)) {
      const folderItems: MainMenuCharacterEntry<T>[] = [];
      for (const id of orderItem.data) {
        if (seen.has(id)) continue;
        const entry = lookup.get(id);
        if (!entry) continue;
        seen.add(id);
        if (include && !include(entry.char)) continue;
        folderItems.push(entry);
      }
      if (folderItems.length > 0) {
        items.push({
          type: "folder",
          id: orderItem.id,
          name: orderItem.name,
          color: orderItem.color,
          imgFile: orderItem.imgFile,
          items: folderItems,
        });
      }
    }
  }

  for (let index = 0; index < characters.length; index++) {
    const char = characters[index];
    if (char.trashTime || seen.has(char.chaId)) continue;
    seen.add(char.chaId);
    if (include && !include(char)) continue;
    items.push({ type: "character", char, index, matchScore: 0 });
  }

  return items;
}

export function flattenSidebarOrderedCharacters<
  T extends OrderableCharacter,
>(
  characters: readonly T[],
  characterOrder: readonly (string | folder)[] = [],
  options?: {
    includePredicate?: (char: T) => boolean;
  },
): MainMenuCharacterEntry<T>[] {
  const orderedItems = buildSidebarOrderedMainMenuItems(
    characters,
    characterOrder,
    options,
  );
  const flat: MainMenuCharacterEntry<T>[] = [];
  for (const item of orderedItems) {
    if (item.type === "character") {
      flat.push({
        char: item.char,
        index: item.index,
        matchScore: item.matchScore,
      });
    } else {
      for (const child of item.items) {
        flat.push(child);
      }
    }
  }
  return flat;
}
