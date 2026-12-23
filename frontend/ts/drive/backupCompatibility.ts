import { v4 as uuidv4 } from "uuid";
import {
  expandCharacterBranchesForCompatibility as expandCharacterBranchesCore,
  expandCharactersForCompatibility as expandCharactersCore,
  expandChatBranchesForCompatibility as expandChatBranchesCore,
  makeLegacyCompatibleDatabase as makeLegacyCompatibleDatabaseCore,
  materializeColdCharacterForCompatibility as materializeColdCharacterCore,
  type ColdStorageValueMap,
  type LegacyCharacterLike,
  type LegacyChatLike,
} from "@risuai/backup-core/format/compatibility";
import { safeStructuredClone } from "../util/polyfill";
import { coldStorageHeader } from "../process/coldstorage/coldstorageData";

type IdFactory = () => string;
type BackupCharacter = LegacyCharacterLike;
export interface ExpandedChatBackup {
  chats: LegacyChatLike[];
  activeIndex: number;
}
export type { ColdStorageValueMap };

export const compatibilityOptions = {
  cloneValue: safeStructuredClone,
  coldStorageHeader,
  idFactory: uuidv4,
};

export function materializeColdCharacterForCompatibility(
  source: BackupCharacter,
  values?: ColdStorageValueMap,
): BackupCharacter {
  return materializeColdCharacterCore(source, values, compatibilityOptions);
}

export function expandChatBranchesForCompatibility(
  source: LegacyChatLike,
  idFactory: IdFactory = uuidv4,
): ExpandedChatBackup {
  return expandChatBranchesCore(source, idFactory, compatibilityOptions);
}

export function expandCharacterBranchesForCompatibility(
  source: BackupCharacter,
  idFactory: IdFactory = uuidv4,
  coldStorageValues?: ColdStorageValueMap,
): BackupCharacter {
  return expandCharacterBranchesCore(
    source,
    idFactory,
    coldStorageValues,
    compatibilityOptions,
  );
}

export function expandCharactersForCompatibility(
  characters: BackupCharacter[],
  idFactory: IdFactory = uuidv4,
  coldStorageValues?: ColdStorageValueMap,
): BackupCharacter[] {
  return expandCharactersCore(
    characters,
    idFactory,
    coldStorageValues,
    compatibilityOptions,
  );
}

export function makeLegacyCompatibleDatabase<T extends object>(
  database: T,
  coldStorageValues: ColdStorageValueMap = new Map(),
): T {
  return makeLegacyCompatibleDatabaseCore(
    database,
    coldStorageValues,
    compatibilityOptions,
  );
}
