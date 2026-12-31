import { Sha256 } from "@aws-crypto/sha256-js";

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

/**
 * Storage backend interface capable of bounded random-access asset reads.
 * 범위 제한 랜덤 액세스 에셋 읽기를 지원하는 저장소 백엔드 인터페이스.
 */
export interface SyncAssetCapableStorage {
  listSyncAssetKeys(prefix?: string): Promise<string[]>;
  getSyncAssetSize(key: string): Promise<number>;
  readSyncAssetChunk(
    key: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array>;
}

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

/**
 * Wraps a storage backend that implements bounded sync asset reads into a
 * {@link StorageSyncAssetReader}, throwing when the backend lacks support.
 * 범위 제한 동기화 에셋 읽기를 구현한 저장소 백엔드를
 * {@link StorageSyncAssetReader}로 감싸며, 미지원 백엔드면 오류를 발생시킴.
 */
export function createStorageSyncAssetReader(
  storage: SyncAssetCapableStorage | LocalForage,
): StorageSyncAssetReader {
  if ("listSyncAssetKeys" in storage) {
    return {
      listKeys: (prefix) => storage.listSyncAssetKeys(prefix),
      getSize: (key) => storage.getSyncAssetSize(key),
      readChunk: (key, offset, length) => {
        validateStorageSyncAssetChunkRange(offset, length);
        return storage.readSyncAssetChunk(key, offset, length);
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
