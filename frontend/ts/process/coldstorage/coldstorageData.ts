import {
  COLD_STORAGE_HEADER,
  getColdStorageBackupKey,
  getColdStorageBackupName,
  isColdStorageBackupData,
} from "@risuai/backup-core/format/coldStorage";
import { safeStructuredClone } from "../../util/polyfill";
import {
  coldStorageCharacterPayloadSchema,
  coldStorageCharacterResourceSchema,
} from "./coldStorageSchemas";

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

type ColdStorageCharacterResource = ReturnType<
  typeof coldStorageCharacterResourceSchema.parse
>;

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
  cha: ColdStorageCharacterResource,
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
  const parsed = coldStorageCharacterPayloadSchema.safeParse(data);
  if (!parsed.success) return data;

  const cloned = safeStructuredClone(parsed.data);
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

function collectAffectedCharacterKeys(
  character: ColdStorageCharacterReference,
  targetKeys: Set<string>,
  resolvedKeys: Set<string>,
): boolean {
  let isAffected = false;
  for (const key of listColdDataKeysFromCharacter(character)) {
    if (!targetKeys.has(key)) continue;
    resolvedKeys.add(key);
    isAffected = true;
  }
  return isAffected;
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
    if (!collectAffectedCharacterKeys(character, targetKeys, resolvedKeys)) {
      continue;
    }
    characterNames.push(
      character.name?.trim() || character.chaId || "Unknown character",
    );
  }

  return {
    characterNames,
    unresolvedKeys: Array.from(targetKeys).filter(
      (key) => !resolvedKeys.has(key),
    ),
  };
}
