import { isRisuSaveBlocks, decodeRisuSaveBlocks } from "./risuSaveBlocks.ts";
import { gzip, gunzipSync, inflateSync } from "node:zlib";
import { Packr, Unpackr } from "msgpackr";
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

const packr = new Packr({ useRecords: false });
const unpackr = new Unpackr({ int64AsType: "number", useRecords: false });
const gzipAsync = (input: Uint8Array): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    gzip(input, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });

function decodeCompressedLegacyPayload(
  payload: Uint8Array,
  maxOutputLength?: number,
): Uint8Array {
  const options =
    maxOutputLength === undefined ? undefined : { maxOutputLength };
  try {
    return gunzipSync(payload, options);
  } catch (gzipError) {
    try {
      // Transitional HaejeokRisu server builds wrote zlib-wrapped deflate
      // bytes behind the same legacy header. Keep those backups readable.
      return inflateSync(payload, options);
    } catch {
      throw gzipError;
    }
  }
}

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

export async function encodeLegacyBackupDatabase(
  database: unknown,
): Promise<Buffer> {
  const packed = packr.encode(database);
  const compressed = await gzipAsync(packed);
  return Buffer.concat([COMPRESSED_HEADER, compressed]);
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

export async function encodeLegacyCompatibleBackupDatabase<
  T extends LegacyCompatibleDatabaseSource,
>(
  database: T,
  coldStorageValues: ColdStorageValueMap = new Map(),
): Promise<Buffer> {
  const expanded = expandPortableDatabaseBranchGraphsForCompatibility(database);
  const compatible = makeLegacyCompatibleDatabase(expanded, coldStorageValues);
  return await encodeLegacyBackupDatabase(compatible);
}

export function decodeLegacyBackupDatabase(
  data: Uint8Array,
  options: { maxOutputBytes?: number } = {},
): unknown {
  if (isRisuSaveBlocks(data)) {
    return decodeRisuSaveBlocks(data, options.maxOutputBytes);
  }
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buffer.subarray(0, COMPRESSED_HEADER.length).equals(COMPRESSED_HEADER)) {
    return unpackr.decode(
      decodeCompressedLegacyPayload(
        buffer.subarray(COMPRESSED_HEADER.length),
        options.maxOutputBytes,
      ),
    );
  }

  if (buffer.subarray(0, RAW_HEADER.length).equals(RAW_HEADER)) {
    return unpackr.decode(buffer.subarray(RAW_HEADER.length));
  }

  return unpackr.decode(buffer);
}

export {
  COMPRESSED_HEADER as LEGACY_COMPRESSED_DATABASE_HEADER,
  RAW_HEADER as LEGACY_RAW_DATABASE_HEADER,
  makeLegacyCompatibleDatabase,
};
