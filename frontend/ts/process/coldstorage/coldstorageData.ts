import {
  COLD_STORAGE_HEADER,
  getColdStorageBackupKey,
  getColdStorageBackupName,
  isColdStorageBackupData,
} from "@risuai/backup-core/coldStorage";
import { safeStructuredClone } from "../../util/polyfill";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

export interface ColdStorageCharacterReference {
  chaId: string;
  name?: string;
  coldstorage?: string;
  coldStoragedChats?: string[];
  chats?: Array<{
    message?: Array<{ data?: string }>;
  }>;
}

export interface ColdStorageDatabaseReference {
  characters?: Array<ColdStorageCharacterReference | null | undefined>;
}

export const coldStorageHeader = COLD_STORAGE_HEADER;
export {
  getColdStorageBackupKey,
  getColdStorageBackupName,
  isColdStorageBackupData,
};

function replaceData(
  data: string,
  replacer: { [key: string]: string },
): string;
function replaceData(
  data: string | undefined,
  replacer: { [key: string]: string },
): string | undefined;
function replaceData(
  data: string | undefined,
  replacer: { [key: string]: string },
) {
  if (!data) return data;

  return replacer[data] ?? data;
}

function replaceCharacterResources(
  cha: character | groupChat,
  replacer: { [key: string]: string },
) {
  cha.image = replaceData(cha.image, replacer);

  if (cha.emotionImages) {
    for (let i = 0; i < cha.emotionImages.length; i++) {
      cha.emotionImages[i][1] = replaceData(cha.emotionImages[i][1], replacer);
    }
  }

  if (cha.type !== "group" && cha.additionalAssets) {
    for (let i = 0; i < cha.additionalAssets.length; i++) {
      cha.additionalAssets[i][1] = replaceData(
        cha.additionalAssets[i][1],
        replacer,
      );
    }
  }
}

export function replaceColdStoragePayloadResources(
  data: unknown,
  replacer: { [key: string]: string },
): unknown {
  if (
    !data ||
    typeof data !== "object" ||
    !("character" in data) ||
    !data.character ||
    typeof data.character !== "object"
  ) {
    return data;
  }

  const cloned = safeStructuredClone(data) as {
    character: character | groupChat;
  };
  replaceCharacterResources(cloned.character, replacer);
  return cloned;
}

function listColdDataKeysFromCharacter(
  character: ColdStorageCharacterReference,
): string[] {
  const keys: string[] = [];
  if (character.coldstorage) {
    keys.push(character.coldstorage);
    keys.push(...(character.coldStoragedChats ?? []));
  }
  for (const chat of character.chats ?? []) {
    const firstMessage = chat.message?.[0];
    if (firstMessage?.data?.startsWith(coldStorageHeader)) {
      keys.push(firstMessage.data.slice(coldStorageHeader.length));
    }
  }
  return keys;
}

export function listColdDataKeysFromDb(
  db: ColdStorageDatabaseReference | null | undefined,
): string[] {
  const keys = new Set<string>();
  for (const character of db?.characters ?? []) {
    if (!character) continue;

    for (const key of listColdDataKeysFromCharacter(character)) keys.add(key);
  }
  return Array.from(keys);
}

export function getColdStorageAffectedCharacters(
  db: ColdStorageDatabaseReference | null | undefined,
  unavailableKeys: Iterable<string>,
): {
  characterNames: string[];
  unresolvedKeys: string[];
} {
  const targetKeys = new Set(unavailableKeys);
  const resolvedKeys = new Set<string>();
  const characterNames: string[] = [];

  for (const character of db?.characters ?? []) {
    if (!character) continue;

    let isAffected = false;
    for (const key of listColdDataKeysFromCharacter(character)) {
      if (targetKeys.has(key)) {
        resolvedKeys.add(key);
        isAffected = true;
      }
    }

    if (isAffected) {
      characterNames.push(
        character.name?.trim() || character.chaId || "Unknown character",
      );
    }
  }

  return {
    characterNames,
    unresolvedKeys: Array.from(targetKeys).filter(
      (key) => !resolvedKeys.has(key),
    ),
  };
}
