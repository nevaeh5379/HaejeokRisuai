import * as crypto from "crypto";
import * as fs from "fs";
import * as fsp from "fs/promises";
import type { FileHandle } from "fs/promises";
import * as os from "os";
import * as path from "path";
import { z } from "zod";
import { asError, errorMessage, onBoundaryError } from "../boundaries/error.ts";
import { safeParseJsonWithSchema } from "../boundaries/json.ts";
import {
  FLOAT_BYTES,
  MAX_DIMENSIONS,
  MAX_FLOATS_PER_INDEX,
  MAX_PERSIST_DISK_BYTES,
  MAX_REVISION_LENGTH,
  MAX_VECTORS_PER_INDEX,
} from "./vectorIndexLimits.ts";

export interface VectorEntry {
  signature: string;
  embedding: Float32Array;
}

export interface VectorIndexState {
  vectors: Map<string, VectorEntry>;
  floatCount: number;
  dimension: number | null;
  lastAccess: number;
  revision: string | null;
  pendingRevision: string | null;
  pendingSignatures: Map<string, string> | null;
  persistenceTouchedAt?: number;
}

export interface DiskScan {
  indexes: number;
  vectors: number;
  bytes: number;
}

interface PersistedEntry {
  id: string;
  signature: string;
}

interface PersistedMetadata {
  version: number;
  indexId: string;
  revision: string | null;
  dimension: number | null;
  entries: PersistedEntry[];
}

interface PersistedCacheInfo {
  metadata: PersistedMetadata;
  size: number;
}

interface SnapshotEntry {
  id: string;
  signature: string;
  embedding: Float32Array;
}

interface PersistedSnapshot {
  indexId: string;
  revision: string | null;
  dimension: number | null;
  entries: SnapshotEntry[];
}

interface PersistTimerEntry {
  timer: NodeJS.Timeout;
  index: VectorIndexState;
  directory: string;
}

interface PersistedFileInfo {
  filePath: string;
  size: number;
  mtimeMs: number;
}

const persistedMetadataSchema = z.strictObject({
  version: z.number(),
  indexId: z.string(),
  revision: z.string().nullable(),
  dimension: z.number().nullable(),
  entries: z.array(z.strictObject({ id: z.string(), signature: z.string() })),
});

const PERSIST_MAGIC = Buffer.from("RISUVEC1");
const PERSIST_HEADER_BYTES = PERSIST_MAGIC.length + 4;
const PERSIST_VERSION = 1;
const PERSIST_DEBOUNCE_MS = 100;
const PERSIST_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const MAX_METADATA_BYTES = 64 * 1024 * 1024;

const persistTimers = new Map<string, PersistTimerEntry>();
const persistPromises = new Map<string, Promise<void>>();
let prunePromise: Promise<void> = Promise.resolve();
let persistenceDir: string | null = null;

function validatePersistedRevision(revision: string): void {
  if (revision.length === 0 || revision.length > MAX_REVISION_LENGTH) {
    throw new TypeError("Invalid vector index revision");
  }
}

function persistenceFilePath(
  indexId: string,
  directory: string | null = persistenceDir,
): string | null {
  if (!directory) return null;
  const digest = crypto.createHash("sha256").update(indexId).digest("hex");
  return path.join(directory, `${digest}.rvec`);
}

function configureVectorIndexPersistence(directory?: string): void {
  persistenceDir = directory ? path.resolve(directory) : null;
  if (!persistenceDir) return;
  fs.mkdirSync(persistenceDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(persistenceDir, 0o700);
  } catch {
    // Some filesystems reject chmod; directory permissions stay best effort.
  }
}

async function collectPersistedFiles(
  directory: string,
): Promise<PersistedFileInfo[]> {
  const dirents = await fsp.readdir(directory, { withFileTypes: true });
  const files: PersistedFileInfo[] = [];
  for (const dirent of dirents) {
    if (!dirent.isFile() || !dirent.name.endsWith(".rvec")) continue;
    const filePath = path.join(directory, dirent.name);
    const stat = await fsp.stat(filePath).catch(() => null);
    if (!stat) continue;
    files.push({ filePath, size: stat.size, mtimeMs: stat.mtimeMs });
  }
  return files;
}

async function prunePersistenceDirectory(
  directory: string | null,
): Promise<void> {
  if (!directory) return;
  const files = await collectPersistedFiles(directory);
  let totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes <= MAX_PERSIST_DISK_BYTES) return;
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const file of files) {
    if (totalBytes <= MAX_PERSIST_DISK_BYTES) break;
    await fsp.unlink(file.filePath).catch(() => {
      // Removal failures are tolerated; the next prune retries.
    });
    totalBytes -= file.size;
  }
}

function schedulePersistencePrune(directory: string | null): void {
  prunePromise = prunePromise
    .catch(() => {
      // A failed prune must not break the persistence chain.
    })
    .then(() => prunePersistenceDirectory(directory))
    .catch(
      onBoundaryError((error) => {
        console.warn("[VectorIndex] Failed to prune persistent cache:", error);
      }),
    );
}

function snapshotIndex(
  indexId: string,
  index: VectorIndexState,
): PersistedSnapshot {
  return {
    indexId,
    revision: index.revision,
    dimension: index.dimension,
    entries: Array.from(index.vectors.entries(), ([id, value]) => ({
      id,
      signature: value.signature,
      embedding: value.embedding,
    })),
  };
}

async function writeEmbeddingBytes(
  handle: FileHandle,
  embedding: Float32Array,
): Promise<void> {
  if (os.endianness() === "LE") {
    await handle.write(
      Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength),
    );
    return;
  }
  const encoded = Buffer.allocUnsafe(embedding.byteLength);
  for (let i = 0; i < embedding.length; i++) {
    encoded.writeFloatLE(embedding[i], i * FLOAT_BYTES);
  }
  await handle.write(encoded);
}

async function writeIndexSnapshot(
  snapshot: PersistedSnapshot,
  directory: string | null,
): Promise<void> {
  const filePath = persistenceFilePath(snapshot.indexId, directory);
  if (!filePath) return;
  const metadata = Buffer.from(
    JSON.stringify({
      version: PERSIST_VERSION,
      indexId: snapshot.indexId,
      revision: snapshot.revision,
      dimension: snapshot.dimension,
      entries: snapshot.entries.map(({ id, signature }) => ({
        id,
        signature,
      })),
    }),
    "utf8",
  );
  if (metadata.length > MAX_METADATA_BYTES) {
    throw new RangeError("Vector index cache metadata is too large");
  }
  const header = Buffer.allocUnsafe(PERSIST_HEADER_BYTES);
  PERSIST_MAGIC.copy(header, 0);
  header.writeUInt32LE(metadata.length, PERSIST_MAGIC.length);
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let handle: FileHandle | undefined;
  try {
    handle = await fsp.open(tempPath, "w", 0o644);
    await handle.write(header);
    await handle.write(metadata);
    for (const entry of snapshot.entries) {
      await writeEmbeddingBytes(handle, entry.embedding);
    }
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fsp.rename(tempPath, filePath);
    schedulePersistencePrune(directory);
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {
        // Closing can fail after a write error; cleanup continues.
      });
    }
    await fsp.unlink(tempPath).catch(() => {
      // The temp file may not exist yet.
    });
    throw error;
  }
}

function enqueuePersist(
  indexId: string,
  index: VectorIndexState,
  directory: string | null = persistenceDir,
): void {
  if (!directory) return;
  const previous = persistPromises.get(indexId) ?? Promise.resolve();
  const next = previous
    .catch(() => {
      // Earlier failures must not block later snapshots.
    })
    .then(() => writeIndexSnapshot(snapshotIndex(indexId, index), directory))
    .catch(
      onBoundaryError((error) => {
        console.warn("[VectorIndex] Failed to persist %s:", indexId, error);
      }),
    );
  persistPromises.set(indexId, next);
  void next.finally(() => {
    if (persistPromises.get(indexId) === next) persistPromises.delete(indexId);
  });
}

function schedulePersist(indexId: string, index: VectorIndexState): void {
  if (!persistenceDir) return;
  const existing = persistTimers.get(indexId);
  if (existing) clearTimeout(existing.timer);
  const directory = persistenceDir;
  const timer = setTimeout(() => {
    persistTimers.delete(indexId);
    enqueuePersist(indexId, index, directory);
  }, PERSIST_DEBOUNCE_MS);
  timer.unref();
  persistTimers.set(indexId, { timer, index, directory });
}

async function flushVectorIndexPersistence(): Promise<void> {
  for (const [indexId, pending] of persistTimers) {
    clearTimeout(pending.timer);
    enqueuePersist(indexId, pending.index, pending.directory);
  }
  persistTimers.clear();
  await Promise.all(Array.from(persistPromises.values()));
  await prunePromise;
}

async function readMetadataBuffer(handle: FileHandle): Promise<Buffer | null> {
  const header = Buffer.alloc(PERSIST_HEADER_BYTES);
  const headerRead = await handle.read(header, 0, header.length, 0);
  if (headerRead.bytesRead !== header.length) return null;
  const magicMatches = header
    .subarray(0, PERSIST_MAGIC.length)
    .equals(PERSIST_MAGIC);
  if (!magicMatches) return null;
  const metadataLength = header.readUInt32LE(PERSIST_MAGIC.length);
  if (metadataLength <= 0 || metadataLength > MAX_METADATA_BYTES) return null;
  const metadataBuffer = Buffer.alloc(metadataLength);
  const metadataRead = await handle.read(
    metadataBuffer,
    0,
    metadataLength,
    PERSIST_HEADER_BYTES,
  );
  if (metadataRead.bytesRead !== metadataLength) return null;
  return metadataBuffer;
}

function parsePersistedMetadata(text: string): PersistedMetadata {
  const parsed = safeParseJsonWithSchema(text, persistedMetadataSchema);
  if (!parsed?.success) throw new Error("Invalid vector index cache metadata");
  const metadata = parsed.data;
  if (metadata.version !== PERSIST_VERSION) {
    throw new Error("Invalid vector index cache metadata version");
  }
  return metadata;
}

async function readPersistedMetadata(
  filePath: string,
): Promise<PersistedCacheInfo | null> {
  let handle: FileHandle | undefined;
  try {
    handle = await fsp.open(filePath, "r");
    const metadataBuffer = await readMetadataBuffer(handle);
    if (!metadataBuffer) return null;
    const metadata = parsePersistedMetadata(metadataBuffer.toString("utf8"));
    const stat = await handle.stat();
    return { metadata, size: stat.size };
  } catch {
    return null;
  } finally {
    if (handle) {
      await handle.close().catch(() => {
        // Best-effort close of a possibly broken handle.
      });
    }
  }
}

function readPersistedMetadataLength(encoded: Buffer): number {
  const magicMatches =
    encoded.length >= PERSIST_HEADER_BYTES &&
    encoded.subarray(0, PERSIST_MAGIC.length).equals(PERSIST_MAGIC);
  if (!magicMatches) throw new Error("Invalid vector index cache header");
  const metadataLength = encoded.readUInt32LE(PERSIST_MAGIC.length);
  if (
    metadataLength <= 0 ||
    metadataLength > MAX_METADATA_BYTES ||
    PERSIST_HEADER_BYTES + metadataLength > encoded.length
  ) {
    throw new Error("Invalid vector index cache metadata length");
  }
  return metadataLength;
}

function parsePersistedCacheMetadata(
  encoded: Buffer,
  metadataLength: number,
  indexId: string,
): PersistedMetadata {
  const json = encoded
    .subarray(PERSIST_HEADER_BYTES, PERSIST_HEADER_BYTES + metadataLength)
    .toString("utf8");
  const metadata = parsePersistedMetadata(json);
  if (metadata.indexId !== indexId) {
    throw new Error(
      "Vector index cache metadata does not match the requested index",
    );
  }
  return metadata;
}

function validatePersistedDimension(metadata: PersistedMetadata): number | null {
  if (metadata.entries.length === 0) return null;
  const dimension = metadata.dimension;
  if (
    dimension === null ||
    !Number.isSafeInteger(dimension) ||
    dimension <= 0 ||
    dimension > MAX_DIMENSIONS
  ) {
    throw new RangeError("Persisted vector index has invalid dimensions");
  }
  return dimension;
}

function readPersistedPayload(
  encoded: Buffer,
  metadataLength: number,
  floatCount: number,
): Buffer {
  const payloadOffset = PERSIST_HEADER_BYTES + metadataLength;
  const payloadBytes = floatCount * FLOAT_BYTES;
  if (encoded.length !== payloadOffset + payloadBytes) {
    throw new Error(
      "Persisted vector index payload length does not match metadata",
    );
  }
  return encoded.subarray(payloadOffset);
}

function readEmbeddingBytes(
  storage: ArrayBuffer,
  offset: number,
  dimension: number,
): Float32Array {
  if (os.endianness() === "LE") {
    return new Float32Array(storage, offset, dimension);
  }
  const embedding = new Float32Array(dimension);
  const view = new DataView(storage, offset, dimension * FLOAT_BYTES);
  for (let j = 0; j < dimension; j++) {
    embedding[j] = view.getFloat32(j * FLOAT_BYTES, true);
  }
  return embedding;
}

function decodePersistedVectors(
  entries: PersistedEntry[],
  payload: Buffer,
  dimension: number,
): Map<string, VectorEntry> {
  const storage = new ArrayBuffer(payload.length);
  new Uint8Array(storage).set(payload);
  const vectors = new Map<string, VectorEntry>();
  for (let i = 0; i < entries.length; i++) {
    const descriptor = entries[i];
    if (!descriptor.id) throw new Error("Persisted vector id is missing");
    const embedding = readEmbeddingBytes(
      storage,
      i * dimension * FLOAT_BYTES,
      dimension,
    );
    for (const value of embedding) {
      if (!Number.isFinite(value)) {
        throw new Error("Persisted embedding contains a non-finite value");
      }
    }
    vectors.set(descriptor.id, { signature: descriptor.signature, embedding });
  }
  return vectors;
}

function buildPersistedIndex(
  indexId: string,
  filePath: string,
): VectorIndexState {
  const encoded = fs.readFileSync(filePath);
  const metadataLength = readPersistedMetadataLength(encoded);
  const metadata = parsePersistedCacheMetadata(
    encoded,
    metadataLength,
    indexId,
  );
  if (metadata.entries.length > MAX_VECTORS_PER_INDEX) {
    throw new RangeError("Persisted vector index contains too many vectors");
  }
  const dimension = validatePersistedDimension(metadata);
  if (metadata.revision !== null) validatePersistedRevision(metadata.revision);
  const floatCount = metadata.entries.length * (dimension ?? 0);
  if (floatCount > MAX_FLOATS_PER_INDEX) {
    throw new RangeError("Persisted vector index exceeds the memory limit");
  }
  const payload = readPersistedPayload(encoded, metadataLength, floatCount);
  const vectors = decodePersistedVectors(
    metadata.entries,
    payload,
    dimension ?? 0,
  );
  const state: VectorIndexState = {
    vectors,
    floatCount,
    dimension,
    lastAccess: Date.now(),
    revision: metadata.revision,
    pendingRevision: null,
    pendingSignatures: null,
  };
  return state;
}

function reportInvalidCache(
  indexId: string,
  filePath: string,
  error: Error,
): void {
  const detail = errorMessage(error);
  console.warn(
    "[VectorIndex] Ignoring invalid persisted cache for %s:",
    indexId,
    detail,
  );
  try {
    fs.unlinkSync(filePath);
  } catch {
    // The cache file may already be gone.
  }
}

function loadPersistedIndex(indexId: string): VectorIndexState | null {
  const filePath = persistenceFilePath(indexId);
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return buildPersistedIndex(indexId, filePath);
  } catch (error) {
    reportInvalidCache(indexId, filePath, asError(error));
    return null;
  }
}

function touchPersistenceAccess(
  indexId: string,
  index: VectorIndexState,
): void {
  if (!persistenceDir) return;
  const now = Date.now();
  if (now - (index.persistenceTouchedAt ?? 0) < PERSIST_TOUCH_INTERVAL_MS) {
    return;
  }
  const filePath = persistenceFilePath(indexId);
  if (!filePath) return;
  try {
    const time = new Date(now);
    fs.utimesSync(filePath, time, time);
  } catch {
    // utimes can fail on read-only mounts; ignore.
  }
  index.persistenceTouchedAt = now;
}

async function collectDiskScan(scopePrefix: string): Promise<DiskScan> {
  if (!persistenceDir) return { indexes: 0, vectors: 0, bytes: 0 };
  const directory = persistenceDir;
  const dirents = await fsp
    .readdir(directory, { withFileTypes: true })
    .catch(() => []);
  let diskIndexes = 0;
  let diskVectors = 0;
  let diskBytes = 0;
  for (const dirent of dirents) {
    if (!dirent.isFile() || !dirent.name.endsWith(".rvec")) continue;
    const inspected = await readPersistedMetadata(
      path.join(directory, dirent.name),
    );
    if (!inspected) continue;
    if (scopePrefix && !inspected.metadata.indexId.startsWith(scopePrefix)) {
      continue;
    }
    diskIndexes += 1;
    diskVectors += inspected.metadata.entries.length;
    diskBytes += inspected.size;
  }
  return { indexes: diskIndexes, vectors: diskVectors, bytes: diskBytes };
}

async function clearDiskFiles(
  scopePrefix: string,
): Promise<{ indexes: number; bytes: number }> {
  if (!persistenceDir) return { indexes: 0, bytes: 0 };
  const directory = persistenceDir;
  const dirents = await fsp
    .readdir(directory, { withFileTypes: true })
    .catch(() => []);
  let diskIndexes = 0;
  let diskBytes = 0;
  for (const dirent of dirents) {
    if (!dirent.isFile() || !dirent.name.endsWith(".rvec")) continue;
    const filePath = path.join(directory, dirent.name);
    const inspected = await readPersistedMetadata(filePath);
    if (!inspected) continue;
    if (scopePrefix && !inspected.metadata.indexId.startsWith(scopePrefix)) {
      continue;
    }
    await fsp.unlink(filePath).catch(() => {
      // The file may already be gone.
    });
    diskIndexes += 1;
    diskBytes += inspected.size;
  }
  return { indexes: diskIndexes, bytes: diskBytes };
}

function isPersistenceEnabled(): boolean {
  return Boolean(persistenceDir);
}

function countPendingWrites(scopePrefix: string): number {
  const pending = new Set<string>([
    ...persistTimers.keys(),
    ...persistPromises.keys(),
  ]);
  let count = 0;
  for (const indexId of pending) {
    if (!scopePrefix || indexId.startsWith(scopePrefix)) count += 1;
  }
  return count;
}

function clearPersistTimers(scopePrefix: string): void {
  for (const [indexId, pending] of Array.from(persistTimers.entries())) {
    if (scopePrefix && !indexId.startsWith(scopePrefix)) continue;
    clearTimeout(pending.timer);
    persistTimers.delete(indexId);
  }
}

async function awaitPersistPromises(scopePrefix: string): Promise<void> {
  const matching = Array.from(persistPromises.entries())
    .filter(([indexId]) => !scopePrefix || indexId.startsWith(scopePrefix))
    .map(([, promise]) => promise);
  await Promise.all(matching);
}

export {
  awaitPersistPromises,
  clearDiskFiles,
  clearPersistTimers,
  collectDiskScan,
  configureVectorIndexPersistence,
  countPendingWrites,
  flushVectorIndexPersistence,
  isPersistenceEnabled,
  loadPersistedIndex,
  schedulePersist,
  touchPersistenceAccess,
};