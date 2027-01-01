import {
  decodeLegacyBackupDatabase,
  encodeLegacyBackupDatabase,
} from "../../boundaries/nodeBackup.ts";
import {
  makeLegacyCompatibleDatabase,
  type ColdStorageValueMap,
} from "../../format/compatibility.ts";
import { expandPortableDatabaseBranchGraphsForCompatibility } from "../../format/portableBranches.ts";
import {
  BackupContainerEntryHeaderError,
  createBackupContainerEntryHeader,
} from "../../container/stream.ts";
import {
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
  LEGACY_RAW_DATABASE_HEADER_BYTES,
} from "../../format/legacyHeaders.ts";

const RAW_HEADER = Buffer.from(LEGACY_RAW_DATABASE_HEADER_BYTES);
const COMPRESSED_HEADER = Buffer.from(LEGACY_COMPRESSED_DATABASE_HEADER_BYTES);

export function createLocalBackupEntryHeader(
  name: string,
  size: number,
): Buffer {
  try {
    return Buffer.from(createBackupContainerEntryHeader(name, size));
  } catch (error) {
    if (error instanceof BackupContainerEntryHeaderError) {
      if (error.code === "invalid_name") {
        throw new Error(`Invalid local backup entry name: ${name}`, {
          cause: error,
        });
      }

      throw new Error(`Local backup entry is too large: ${name}`, {
        cause: error,
      });
    }
    throw error;
  }
}

/** Database shape accepted by the legacy-compatible encoder. */
interface LegacyCompatibleDatabaseSource {
  characters?: Array<{
    chats?: Array<{
      id?: string;
      name?: string;
      message?: Array<{ chatId?: string }>;
    }>;
    chatPage?: number;
  }>;
}

export async function encodeLegacyCompatibleBackupDatabase(
  database: LegacyCompatibleDatabaseSource,
  coldStorageValues: ColdStorageValueMap = new Map(),
): Promise<Buffer> {
  const expanded = expandPortableDatabaseBranchGraphsForCompatibility(database);
  const compatible = makeLegacyCompatibleDatabase(expanded, coldStorageValues);
  return await encodeLegacyBackupDatabase(compatible);
}

export {
  COMPRESSED_HEADER as LEGACY_COMPRESSED_DATABASE_HEADER,
  RAW_HEADER as LEGACY_RAW_DATABASE_HEADER,
  decodeLegacyBackupDatabase,
  encodeLegacyBackupDatabase,
  makeLegacyCompatibleDatabase,
};
