import { z } from "zod";
import { VECTOR_SEARCH_METRICS } from "../../../../shared/protocol/compute.ts";
import {
  FLOAT_BYTES,
  MAX_DIMENSIONS,
  MAX_FLOATS_PER_INDEX,
  MAX_INDEXES,
  MAX_INDEX_ID_LENGTH,
  MAX_PERSIST_DISK_BYTES,
  MAX_REVISION_LENGTH,
  MAX_TOTAL_FLOATS,
  MAX_VECTORS_PER_INDEX,
} from "./vectorIndexLimits.ts";
import {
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
} from "./vectorIndexPersistence.ts";
import type {
  DiskScan,
  VectorEntry,
  VectorIndexState,
} from "./vectorIndexPersistence.ts";

interface VectorIndexStatus {
  ready: boolean;
  missingIds: string[];
  size: number;
}

interface SyncAccumulator {
  activeIds: Set<string>;
  missingIds: string[];
  pendingSignatures: Map<string, string>;
}

interface RawDescriptor {
  id: unknown;
  signature: unknown;
}

interface RawEntry {
  id: unknown;
  signature: unknown;
  embedding: unknown;
}

interface ParsedEntry {
  id: string;
  signature: string;
  embedding: Float32Array;
}

interface MemoryCacheStats {
  indexes: number;
  vectors: number;
  bytes: number;
}

interface DiskCacheStats extends DiskScan {
  enabled: boolean;
  pendingWrites: number;
}

interface CacheLimits {
  memoryBytes: number;
  perIndexMemoryBytes: number;
  diskBytes: number;
  memoryIndexes: number;
  vectorsPerIndex: number;
}

interface VectorIndexCacheStats {
  memory: MemoryCacheStats;
  disk: DiskCacheStats;
  limits: CacheLimits;
}

interface ClearCacheResult {
  memoryIndexes: number;
  memoryVectors: number;
  diskIndexes: number;
  diskBytes: number;
}

const rawDescriptorSchema = z.strictObject({
  id: z.unknown(),
  signature: z.unknown(),
});

const rawEntrySchema = z.strictObject({
  id: z.unknown(),
  signature: z.unknown(),
  embedding: z.unknown(),
});

const indexes = new Map<string, VectorIndexState>();

function requireIndexId(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_INDEX_ID_LENGTH
  ) {
    throw new TypeError("Invalid vector index id");
  }
  return value;
}

function requireRevision(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_REVISION_LENGTH
  ) {
    throw new TypeError("Invalid vector index revision");
  }
  return value;
}

function oldestIndexId(excludeId: string | null): string | undefined {
  let oldestId: string | undefined;
  let oldestAccess = Infinity;
  for (const [key, value] of indexes) {
    if (key === excludeId) continue;
    if (value.lastAccess < oldestAccess) {
      oldestAccess = value.lastAccess;
      oldestId = key;
    }
  }
  return oldestId;
}

function evictMemoryIndexes(excludeId: string | null = null): void {
  while (indexes.size > MAX_INDEXES) {
    const oldest = oldestIndexId(excludeId);
    if (!oldest) break;
    indexes.delete(oldest);
  }
  let totalFloats = Array.from(indexes.values()).reduce(
    (sum, value) => sum + value.floatCount,
    0,
  );
  if (totalFloats <= MAX_TOTAL_FLOATS) return;
  const candidates = Array.from(indexes.entries())
    .filter(([key]) => key !== excludeId)
    .sort((a, b) => a[1].lastAccess - b[1].lastAccess);
  for (const [key, value] of candidates) {
    if (totalFloats <= MAX_TOTAL_FLOATS) break;
    totalFloats -= value.floatCount;
    indexes.delete(key);
  }
}

function createVectorIndex(): VectorIndexState {
  return {
    vectors: new Map(),
    floatCount: 0,
    dimension: null,
    lastAccess: Date.now(),
    revision: null,
    pendingRevision: null,
    pendingSignatures: null,
  };
}

function touchIndex(indexId: string, create = false): VectorIndexState | null {
  let index = indexes.get(indexId) ?? loadPersistedIndex(indexId);
  if (!index && create) index = createVectorIndex();
  if (!index) return null;
  indexes.set(indexId, index);
  index.lastAccess = Date.now();
  touchPersistenceAccess(indexId, index);
  evictMemoryIndexes(indexId);
  return index;
}

function checkVectorIndexRevision(
  indexId: unknown,
  revision: unknown,
): VectorIndexStatus {
  const id = requireIndexId(indexId);
  const targetRevision = requireRevision(revision);
  const index = touchIndex(id, false);
  return {
    ready: Boolean(index !== null && index.revision === targetRevision),
    missingIds: [],
    size: index?.vectors.size ?? 0,
  };
}

function recordDescriptor(
  descriptor: RawDescriptor,
  index: VectorIndexState,
  accumulator: SyncAccumulator,
): void {
  const id = String(descriptor.id ?? "");
  const signature = String(descriptor.signature ?? "");
  if (!id) throw new TypeError("Vector id is required");
  accumulator.activeIds.add(id);
  const existing = index.vectors.get(id);
  if (!existing || existing.signature !== signature) {
    accumulator.missingIds.push(id);
    accumulator.pendingSignatures.set(id, signature);
  }
}

function removeInactiveVectors(
  index: VectorIndexState,
  activeIds: Set<string>,
): void {
  for (const vectorId of index.vectors.keys()) {
    if (activeIds.has(vectorId)) continue;
    const removed = index.vectors.get(vectorId);
    if (removed) index.floatCount -= removed.embedding.length;
    index.vectors.delete(vectorId);
  }
}

function applyRevisionState(
  index: VectorIndexState,
  revision: string | null,
  allPresent: boolean,
  pendingSignatures: Map<string, string>,
): void {
  if (revision === null) {
    index.pendingRevision = null;
    index.pendingSignatures = null;
    return;
  }
  if (allPresent) {
    index.revision = revision;
    index.pendingRevision = null;
    index.pendingSignatures = null;
  } else {
    index.pendingRevision = revision;
    index.pendingSignatures = pendingSignatures;
  }
}

function parseDescriptors(value: unknown): RawDescriptor[] {
  if (!Array.isArray(value)) {
    throw new TypeError("descriptors must be an array");
  }
  if (value.length > MAX_VECTORS_PER_INDEX) {
    throw new RangeError("Too many vectors");
  }
  const parsed = z.array(rawDescriptorSchema).safeParse(value);
  if (!parsed.success) throw new TypeError("Invalid vector descriptors");
  return parsed.data;
}

function syncVectorIndex(
  indexId: unknown,
  descriptors: unknown,
  revision: unknown = null,
): VectorIndexStatus {
  const parsedDescriptors = parseDescriptors(descriptors);
  const targetRevision = revision === null ? null : requireRevision(revision);
  const id = requireIndexId(indexId);
  const index = touchIndex(id, true);
  if (!index) throw new Error("Vector index is unavailable");
  if (targetRevision === null || index.revision !== targetRevision) {
    index.revision = null;
  }
  const accumulator: SyncAccumulator = {
    activeIds: new Set(),
    missingIds: [],
    pendingSignatures: new Map(),
  };
  for (const descriptor of parsedDescriptors) {
    recordDescriptor(descriptor, index, accumulator);
  }
  removeInactiveVectors(index, accumulator.activeIds);
  if (index.vectors.size === 0) index.dimension = null;
  applyRevisionState(
    index,
    targetRevision,
    accumulator.missingIds.length === 0,
    accumulator.pendingSignatures,
  );
  schedulePersist(id, index);
  return {
    ready: targetRevision !== null && accumulator.missingIds.length === 0,
    missingIds: accumulator.missingIds,
    size: index.vectors.size,
  };
}

function parseEntries(value: unknown): RawEntry[] {
  if (!Array.isArray(value)) throw new TypeError("entries must be an array");
  const parsed = z.array(rawEntrySchema).safeParse(value);
  if (!parsed.success) throw new TypeError("Invalid vector entries");
  return parsed.data;
}

function parseEntryPayload(entry: RawEntry): ParsedEntry {
  const id = String(entry.id ?? "");
  const signature = String(entry.signature ?? "");
  const rawEmbedding = entry.embedding;
  if (!id || !Array.isArray(rawEmbedding)) {
    throw new TypeError("Invalid vector entry");
  }
  if (rawEmbedding.length === 0 || rawEmbedding.length > MAX_DIMENSIONS) {
    throw new RangeError("Invalid embedding dimensions");
  }
  const embedding = Float32Array.from(rawEmbedding, (value: number) =>
    Number(value),
  );
  for (const value of embedding) {
    if (!Number.isFinite(value)) {
      throw new TypeError("Embedding contains a non-finite value");
    }
  }
  return { id, signature, embedding };
}

function upsertEntry(index: VectorIndexState, entry: RawEntry): void {
  const { id, signature, embedding } = parseEntryPayload(entry);
  if (index.dimension !== null && index.dimension !== embedding.length) {
    throw new RangeError(
      "Embedding dimensions do not match the vector index",
    );
  }
  index.dimension = embedding.length;
  const existing = index.vectors.get(id);
  const nextFloatCount =
    index.floatCount - (existing?.embedding.length ?? 0) + embedding.length;
  if (nextFloatCount > MAX_FLOATS_PER_INDEX) {
    throw new RangeError("Vector index memory limit exceeded");
  }
  index.floatCount = nextFloatCount;
  index.vectors.set(id, { signature, embedding });
  if (index.pendingSignatures?.get(id) === signature) {
    index.pendingSignatures.delete(id);
  }
}

function promotePendingRevision(index: VectorIndexState): void {
  if (index.pendingRevision && index.pendingSignatures?.size === 0) {
    index.revision = index.pendingRevision;
    index.pendingRevision = null;
    index.pendingSignatures = null;
  }
}

function upsertVectorIndex(
  indexId: unknown,
  entries: unknown,
): { size: number } {
  const parsedEntries = parseEntries(entries);
  const id = requireIndexId(indexId);
  const index = touchIndex(id, true);
  if (!index) throw new Error("Vector index is unavailable");
  if (index.vectors.size + parsedEntries.length > MAX_VECTORS_PER_INDEX) {
    throw new RangeError("Too many vectors");
  }
  for (const entry of parsedEntries) {
    upsertEntry(index, entry);
  }
  promotePendingRevision(index);
  evictMemoryIndexes(id);
  schedulePersist(id, index);
  return { size: index.vectors.size };
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return -Infinity;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denominator = Math.sqrt(magA) * Math.sqrt(magB);
  return denominator === 0 ? -Infinity : dot / denominator;
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return -Infinity;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

function insertTopKCandidate(
  best: [string, number][],
  candidate: [string, number],
  topK: number,
): void {
  let insertAt = best.length;
  while (insertAt > 0 && candidate[1] > best[insertAt - 1][1]) insertAt--;
  if (insertAt >= topK) return;
  best.splice(insertAt, 0, candidate);
  if (best.length > topK) best.pop();
}

function rankVectors(
  vectors: [string, VectorEntry][],
  query: Float32Array,
  metric: string,
  topK: number | null,
): [string, number][] {
  const compare = metric === "dot" ? dotProduct : cosineSimilarity;
  const score = (embedding: Float32Array): number => compare(query, embedding);
  if (topK === null || topK >= vectors.length || topK > 64) {
    const ranked: [string, number][] = vectors.map(([id, value]) => [
      id,
      score(value.embedding),
    ]);
    return topK === null ? ranked : ranked.slice(0, topK);
  }
  const best: [string, number][] = [];
  for (const [id, value] of vectors) {
    const candidate: [string, number] = [id, score(value.embedding)];
    insertTopKCandidate(best, candidate, topK);
  }
  return best;
}

function coerceQuery(rawQuery: unknown, dimension: number | null): Float32Array {
  if (
    !Array.isArray(rawQuery) ||
    rawQuery.length === 0 ||
    rawQuery.length > MAX_DIMENSIONS
  ) {
    throw new RangeError("Invalid query embedding dimensions");
  }
  const query = Float32Array.from(rawQuery, (value: number) => Number(value));
  if (dimension !== null && query.length !== dimension) {
    throw new RangeError("Query dimensions do not match the vector index");
  }
  return query;
}

function normalizeTopK(topK: unknown): number | null {
  if (topK === null) return null;
  if (
    typeof topK !== "number" ||
    !Number.isSafeInteger(topK) ||
    topK <= 0 ||
    topK > MAX_VECTORS_PER_INDEX
  ) {
    throw new RangeError("Invalid vector search topK");
  }
  return topK;
}

function searchVectorIndex(
  indexId: unknown,
  queries: unknown,
  metric: unknown = "cosine",
  topK: unknown = null,
): [string, number][][] | null {
  if (!Array.isArray(queries)) throw new TypeError("queries must be an array");
  if (
    typeof metric !== "string" ||
    !VECTOR_SEARCH_METRICS.some((allowed) => allowed === metric)
  ) {
    throw new TypeError("Invalid vector search metric");
  }
  const limit = normalizeTopK(topK);
  const id = requireIndexId(indexId);
  const index = touchIndex(id, false);
  if (!index) return null;
  const vectors = Array.from(index.vectors.entries());
  return queries.map((rawQuery) =>
    rankVectors(vectors, coerceQuery(rawQuery, index.dimension), metric, limit),
  );
}

function collectMemoryStats(scopePrefix: string): MemoryCacheStats {
  let memoryIndexes = 0;
  let memoryVectors = 0;
  let memoryFloats = 0;
  for (const [indexId, index] of indexes) {
    if (scopePrefix && !indexId.startsWith(scopePrefix)) continue;
    memoryIndexes += 1;
    memoryVectors += index.vectors.size;
    memoryFloats += index.floatCount;
  }
  return {
    indexes: memoryIndexes,
    vectors: memoryVectors,
    bytes: memoryFloats * FLOAT_BYTES,
  };
}

function buildCacheLimits(): CacheLimits {
  return {
    memoryBytes: MAX_TOTAL_FLOATS * FLOAT_BYTES,
    perIndexMemoryBytes: MAX_FLOATS_PER_INDEX * FLOAT_BYTES,
    diskBytes: MAX_PERSIST_DISK_BYTES,
    memoryIndexes: MAX_INDEXES,
    vectorsPerIndex: MAX_VECTORS_PER_INDEX,
  };
}

async function getVectorIndexCacheStats(
  scopePrefix: string = "",
): Promise<VectorIndexCacheStats> {
  const disk = await collectDiskScan(scopePrefix);
  return {
    memory: collectMemoryStats(scopePrefix),
    disk: {
      enabled: isPersistenceEnabled(),
      ...disk,
      pendingWrites: countPendingWrites(scopePrefix),
    },
    limits: buildCacheLimits(),
  };
}

function clearMatchingMemoryIndexes(
  scopePrefix: string,
): { indexes: number; vectors: number } {
  let cleared = 0;
  let vectors = 0;
  for (const [indexId, index] of Array.from(indexes.entries())) {
    if (scopePrefix && !indexId.startsWith(scopePrefix)) continue;
    cleared += 1;
    vectors += index.vectors.size;
    indexes.delete(indexId);
  }
  return { indexes: cleared, vectors };
}

async function clearVectorIndexCache(
  scopePrefix: string = "",
): Promise<ClearCacheResult> {
  clearPersistTimers(scopePrefix);
  await awaitPersistPromises(scopePrefix);
  const memory = clearMatchingMemoryIndexes(scopePrefix);
  const disk = await clearDiskFiles(scopePrefix);
  return {
    memoryIndexes: memory.indexes,
    memoryVectors: memory.vectors,
    diskIndexes: disk.indexes,
    diskBytes: disk.bytes,
  };
}

function clearVectorIndexes(): void {
  clearPersistTimers("");
  indexes.clear();
}

export {
  configureVectorIndexPersistence,
  flushVectorIndexPersistence,
  getVectorIndexCacheStats,
  clearVectorIndexCache,
  checkVectorIndexRevision,
  syncVectorIndex,
  upsertVectorIndex,
  searchVectorIndex,
  clearVectorIndexes,
};