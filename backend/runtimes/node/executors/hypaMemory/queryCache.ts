import * as crypto from "node:crypto";
import type { HypaConfig } from "./types.ts";
import { normalizeHypaModel } from "./parsing.ts";

/** Cache metrics collected per query scope. 쿼리 스코프별로 수집되는 캐시 지표. */
export interface QueryCacheMetric {
  hits: number;
  misses: number;
  coalesced: number;
}

/** One cached query embedding entry. 캐시된 쿼리 임베딩 항목 하나. */
interface QueryCacheEntry {
  scope: string;
  embedding: Float32Array;
}

/** In-flight batch entry used to coalesce duplicate queries. 중복 쿼리를 통합하기 위한 진행 중 배치 항목. */
export interface QueryInflightEntry {
  scope: string;
  epoch: number;
  promise: Promise<Map<string, number[]>>;
}

/** Statistics payload returned by the cache stats endpoint. 캐시 통계 엔드포인트가 반환하는 통계 페이로드. */
export interface QueryCacheStats {
  entries: number;
  bytes: number;
  hits: number;
  misses: number;
  coalesced: number;
  limits: { entries: number; bytes: number };
}

const QUERY_CACHE_MAX_ENTRIES = Math.min(
  Math.max(
    Number.parseInt(process.env.RISU_HYPA_QUERY_CACHE_ENTRIES || "1024", 10) ||
      1024,
    32,
  ),
  8192,
);
const QUERY_CACHE_MAX_BYTES =
  Math.min(
    Math.max(
      Number.parseInt(process.env.RISU_HYPA_QUERY_CACHE_MB || "16", 10) || 16,
      1,
    ),
    256,
  ) *
  1024 *
  1024;
const SECRET_FINGERPRINT_CACHE_MAX_ENTRIES = 64;

const queryEmbeddingCache = new Map<string, QueryCacheEntry>();
const queryEmbeddingInflight = new Map<string, QueryInflightEntry>();
const queryCacheMetrics = new Map<string, QueryCacheMetric>();
const queryCacheEpochs = new Map<string, number>();
const secretFingerprintCache = new Map<string, string>();
const secretFingerprintSalt = crypto.randomBytes(16);
let queryCacheBytes = 0;

/** Hashes a value into a short base64url digest. 값을 짧은 base64url 다이제스트로 해시하는 함수. */
export function hash(value?: unknown): string {
  return crypto
    .createHash("sha256")
    .update(String(value))
    .digest("base64url")
    .slice(0, 32);
}

/** Derives an LRU-cached scrypt fingerprint for a secret. 비밀에 대해 LRU 캐시가 적용된 scrypt 지문을 파생하는 함수. */
export function secretFingerprint(value?: unknown): string {
  const secret = String(value);
  const cached = secretFingerprintCache.get(secret);
  if (cached !== undefined) {
    secretFingerprintCache.delete(secret);
    secretFingerprintCache.set(secret, cached);
    return cached;
  }
  const fingerprint = crypto
    .scryptSync(secret, secretFingerprintSalt, 16)
    .toString("base64url");
  secretFingerprintCache.set(secret, fingerprint);
  while (secretFingerprintCache.size > SECRET_FINGERPRINT_CACHE_MAX_ENTRIES) {
    const oldest = secretFingerprintCache.keys().next();
    if (oldest.done) break;
    secretFingerprintCache.delete(oldest.value);
  }
  return fingerprint;
}

/** Returns the mutable metric record for a scope, creating it when absent. 스코프의 가변 지표 레코드를 반환하고 없으면 생성하는 함수. */
export function queryMetric(scope: string): QueryCacheMetric {
  let metric = queryCacheMetrics.get(scope);
  if (!metric) {
    metric = { hits: 0, misses: 0, coalesced: 0 };
    queryCacheMetrics.set(scope, metric);
  }
  return metric;
}

/** Returns the current cache epoch for a scope. 스코프의 현재 캐시 에포크를 반환하는 함수. */
export function queryCacheEpoch(scope: string): number {
  return queryCacheEpochs.get(scope) || 0;
}

/** Builds a fingerprint describing the active embedding provider. 활성 임베딩 프로바이더를 설명하는 지문을 만드는 함수. */
export function queryProviderFingerprint(config: HypaConfig): string {
  const model = normalizeHypaModel(config.hypaModel);
  if (model === "custom") {
    const custom = config.customEmbedding;
    return `custom:${appendEmbeddingsPath(custom.url)}:${custom.model}:${secretFingerprint(custom.key)}`;
  }
  if (model === "voyageContext3") {
    return `voyageContext3:${secretFingerprint(config.voyageApiKey)}`;
  }
  if (model === "voyageContext4") {
    return `voyageContext4:dim2048:${secretFingerprint(config.voyageApiKey)}`;
  }
  return `${model}:${secretFingerprint(config.supaMemoryKey)}`;
}

/** Appends the `/embeddings` suffix to an endpoint URL. 엔드포인트 URL에 `/embeddings` 접미사를 붙이는 함수. */
export function appendEmbeddingsPath(url?: unknown): string {
  let raw = String(url);
  if (raw.endsWith("/embeddings")) return raw;
  while (raw.endsWith("/")) raw = raw.slice(0, -1);
  return `${raw}/embeddings`;
}

/** Returns a cached entry without touching its recency. 최신성 없이 캐시 항목을 반환하는 함수. */
export function getQueryCacheEntry(
  key: string,
): QueryCacheEntry | undefined {
  return queryEmbeddingCache.get(key);
}

/** Returns the in-flight batch promise matching the scope and epoch. 스코프와 에포크가 일치하는 진행 중 배치 프로미스를 반환하는 함수. */
export function getQueryInflightPromise(
  key: string,
  scope: string,
  epoch: number,
): Promise<Map<string, number[]>> | undefined {
  const entry = queryEmbeddingInflight.get(key);
  if (!entry || entry.scope !== scope || entry.epoch !== epoch) {
    return undefined;
  }
  return entry.promise;
}

/** Registers an in-flight batch entry for coalescing. 통합을 위해 진행 중 배치 항목을 등록하는 함수. */
export function setQueryInflightEntry(
  key: string,
  entry: QueryInflightEntry,
): void {
  queryEmbeddingInflight.set(key, entry);
}

/** Removes an in-flight entry when it is still the registered one. 등록된 항목이 여전히 유효할 때 진행 중 항목을 제거하는 함수. */
export function removeQueryInflightEntry(
  key: string,
  entry: QueryInflightEntry,
): void {
  if (queryEmbeddingInflight.get(key) === entry) {
    queryEmbeddingInflight.delete(key);
  }
}

/** Moves a cache entry to the most-recently-used position. 캐시 항목을 가장 최근 사용 위치로 옮기는 함수. */
export function touchQueryCache(key: string, entry: QueryCacheEntry): void {
  queryEmbeddingCache.delete(key);
  queryEmbeddingCache.set(key, entry);
}

/** Stores a validated embedding vector under an LRU byte budget. LRU 바이트 예산 내에서 검증된 임베딩 벡터를 저장하는 함수. */
export function putQueryCache(
  key: string,
  scope: string,
  embedding: readonly number[],
): void {
  const vector = Float32Array.from(embedding, (value) => Number(value));
  if (vector.length === 0) return;
  for (const value of vector) if (!Number.isFinite(value)) return;
  const bytes = vector.byteLength;
  if (bytes > QUERY_CACHE_MAX_BYTES) return;
  const existing = queryEmbeddingCache.get(key);
  if (existing !== undefined) {
    queryCacheBytes -= existing.embedding.byteLength;
    queryEmbeddingCache.delete(key);
  }
  queryEmbeddingCache.set(key, { scope, embedding: vector });
  queryCacheBytes += bytes;
  evictQueryCacheOverflow();
}

/** Evicts least-recently-used entries until the cache fits its limits. 한계에 맞을 때까지 가장 오래된 항목을 제거하는 함수. */
function evictQueryCacheOverflow(): void {
  while (
    queryEmbeddingCache.size > QUERY_CACHE_MAX_ENTRIES ||
    queryCacheBytes > QUERY_CACHE_MAX_BYTES
  ) {
    const oldest = queryEmbeddingCache.entries().next();
    if (oldest.done) break;
    const [key, entry] = oldest.value;
    queryEmbeddingCache.delete(key);
    queryCacheBytes -= entry.embedding.byteLength;
  }
}

/** Aggregates cache occupancy and hit metrics for one scope. 한 스코프의 캐시 점유율과 적중 지표를 집계하는 함수. */
export function getQueryEmbeddingCacheStats(scope: string): QueryCacheStats {
  let entries = 0;
  let bytes = 0;
  for (const entry of queryEmbeddingCache.values()) {
    if (entry.scope !== scope) continue;
    entries += 1;
    bytes += entry.embedding.byteLength;
  }
  const metric = queryCacheMetrics.get(scope) ?? {
    hits: 0,
    misses: 0,
    coalesced: 0,
  };
  return {
    entries,
    bytes,
    hits: metric.hits,
    misses: metric.misses,
    coalesced: metric.coalesced,
    limits: { entries: QUERY_CACHE_MAX_ENTRIES, bytes: QUERY_CACHE_MAX_BYTES },
  };
}

/** Drops every cached entry for one scope and bumps its epoch. 한 스코프의 모든 캐시 항목을 제거하고 에포크를 올리는 함수. */
export function clearQueryEmbeddingCache(scope: string): {
  entries: number;
  bytes: number;
} {
  let entries = 0;
  let bytes = 0;
  for (const [key, entry] of Array.from(queryEmbeddingCache.entries())) {
    if (entry.scope !== scope) continue;
    queryEmbeddingCache.delete(key);
    queryCacheBytes -= entry.embedding.byteLength;
    entries += 1;
    bytes += entry.embedding.byteLength;
  }
  queryCacheMetrics.delete(scope);
  queryCacheEpochs.set(scope, queryCacheEpoch(scope) + 1);
  return { entries, bytes };
}