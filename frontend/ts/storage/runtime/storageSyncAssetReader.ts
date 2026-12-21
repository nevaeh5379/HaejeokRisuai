import { Sha256 } from "@aws-crypto/sha256-js";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

import {
  compareStorageSyncAssetKeys,
  STORAGE_SYNC_ASSET_CHUNK_BYTES,
  STORAGE_SYNC_ASSET_MAX_CONCURRENCY,
  StorageSyncAssetReadError,
  validateStorageSyncAssetChunkRange,
  type StorageSyncAssetManifestEntry,
  type StorageSyncAssetReader,
} from "@risuai/storage-core/storageSyncAsset";

export {
  STORAGE_SYNC_ASSET_CHUNK_BYTES,
  STORAGE_SYNC_ASSET_MAX_CONCURRENCY,
  StorageSyncAssetReadError,
  validateStorageSyncAssetChunkRange,
  type StorageSyncAssetManifestEntry,
  type StorageSyncAssetReader,
} from "@risuai/storage-core/storageSyncAsset";

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new StorageSyncAssetReadError(
      `${label} must be a non-negative safe integer`,
      "invalid_asset_range",
    );
  }
}

const HEX_TABLE: string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

function digestToHex(value: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < value.length; i++) hex += HEX_TABLE[value[i]];

  return hex;
}

function invokeAssetMethod(
  fn: unknown,
  receiver: object,
  args: readonly (string | number)[],
): unknown {
  if (typeof fn !== "function") {
    throw new StorageSyncAssetReadError(
      "This local asset backend cannot provide bounded reads. Migrate browser assets to OPFS before syncing.",
      "bounded_asset_read_unsupported",
    );
  }
  return Reflect.apply(fn, receiver, args);
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new StorageSyncAssetReadError(
      "Asset key listing returned an invalid value",
      "invalid_asset_chunk",
    );
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new StorageSyncAssetReadError(
        "Asset key listing returned an invalid value",
        "invalid_asset_chunk",
      );
    }
    result.push(item);
  }
  return result;
}

function parseAssetSize(value: unknown): number {
  if (typeof value !== "number") {
    throw new StorageSyncAssetReadError(
      "Asset size returned an invalid value",
      "invalid_asset_range",
    );
  }
  return value;
}

function parseAssetChunk(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new StorageSyncAssetReadError(
      "Asset chunk returned an invalid value",
      "invalid_asset_chunk",
    );
  }
  return value;
}

export function createStorageSyncAssetReader(
  storage: unknown,
): StorageSyncAssetReader {
  if (storage === null || typeof storage !== "object") {
    throw new StorageSyncAssetReadError(
      "This local asset backend cannot provide bounded reads. Migrate browser assets to OPFS before syncing.",
      "bounded_asset_read_unsupported",
    );
  }
  const listSyncAssetKeys = objectProperty(storage, "listSyncAssetKeys");
  const getSyncAssetSize = objectProperty(storage, "getSyncAssetSize");
  const readSyncAssetChunk = objectProperty(storage, "readSyncAssetChunk");
  if (
    typeof listSyncAssetKeys === "function" &&
    typeof getSyncAssetSize === "function" &&
    typeof readSyncAssetChunk === "function"
  ) {
    return {
      listKeys: async (prefix) =>
        parseStringArray(
          await invokeAssetMethod(listSyncAssetKeys, storage, [prefix]),
        ),
      getSize: async (key) =>
        parseAssetSize(
          await invokeAssetMethod(getSyncAssetSize, storage, [key]),
        ),
      readChunk: async (key, offset, length) => {
        validateStorageSyncAssetChunkRange(offset, length);
        return parseAssetChunk(
          await invokeAssetMethod(readSyncAssetChunk, storage, [
            key,
            offset,
            length,
          ]),
        );
      },
    };
  }

  throw new StorageSyncAssetReadError(
    "This local asset backend cannot provide bounded reads. Migrate browser assets to OPFS before syncing.",
    "bounded_asset_read_unsupported",
  );
}

export async function hashStorageSyncAsset(
  reader: StorageSyncAssetReader,
  key: string,
): Promise<StorageSyncAssetManifestEntry> {
  const size = await reader.getSize(key);
  assertNonNegativeInteger(size, "Asset size");
  const hash = new Sha256();
  let offset = 0;
  while (offset < size) {
    const length = Math.min(STORAGE_SYNC_ASSET_CHUNK_BYTES, size - offset);
    const chunk = await reader.readChunk(key, offset, length);
    if (chunk.byteLength <= 0 || chunk.byteLength > length) {
      throw new StorageSyncAssetReadError(
        `Asset '${key}' returned an invalid chunk at offset ${offset}`,
        "invalid_asset_chunk",
      );
    }

    hash.update(chunk);
    offset += chunk.byteLength;
  }
  return { key, size, sha256: digestToHex(await hash.digest()) };
}
export interface StorageSyncAssetSummary {
  count: number;
  sizeBytes: number;
}

function extractSortedUniquePrefixKeys(
  rawKeys: string[],
  prefix: string,
): string[] {
  const keySet = new Set<string>();
  for (let i = 0; i < rawKeys.length; i++) {
    const key = rawKeys[i];
    if (key.startsWith(prefix)) keySet.add(key);
  }
  return Array.from(keySet).sort(compareStorageSyncAssetKeys);
}

export async function summarizeStorageSyncAssets(
  reader: StorageSyncAssetReader,
  prefix = "assets/",
  concurrency = 8,
): Promise<StorageSyncAssetSummary> {
  const keys = extractSortedUniquePrefixKeys(
    await reader.listKeys(prefix),
    prefix,
  );
  const workerCount = Math.max(
    1,
    Math.min(Math.floor(concurrency) || 1, keys.length || 1),
  );
  let cursor = 0;
  let sizeBytes = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor++;
      if (index >= keys.length) return;
      const size = await reader.getSize(keys[index]);
      assertNonNegativeInteger(size, "Asset size");
      sizeBytes += size;
    }
  };
  const workers = new Array(workerCount);
  for (let i = 0; i < workerCount; i++) workers[i] = worker();

  await Promise.all(workers);
  return { count: keys.length, sizeBytes };
}

export async function buildStorageSyncAssetManifest(
  reader: StorageSyncAssetReader,
  prefix = "assets/",
): Promise<StorageSyncAssetManifestEntry[]> {
  const keys = extractSortedUniquePrefixKeys(
    await reader.listKeys(prefix),
    prefix,
  );
  const manifest = new Array<StorageSyncAssetManifestEntry>(keys.length);
  let nextIndex = 0;

  const worker = async () => {
    for (;;) {
      const index = nextIndex++;
      if (index >= keys.length) return;
      manifest[index] = await hashStorageSyncAsset(reader, keys[index]);
    }
  };
  const workerCount = Math.min(STORAGE_SYNC_ASSET_MAX_CONCURRENCY, keys.length);
  const workers = new Array(workerCount);
  for (let i = 0; i < workerCount; i++) workers[i] = worker();

  await Promise.all(workers);
  return manifest;
}
