import { z } from "zod";
import { parseJsonValue } from "../../../../../shared/protocol/jsonValue.ts";
import type { JsonValue } from "../../../../../shared/protocol/json.ts";
import type { HypaConfig, HypaModel } from "./types.ts";
import {
  appendEmbeddingsPath,
  getQueryCacheEntry,
  getQueryInflightPromise,
  hash,
  putQueryCache,
  queryCacheEpoch,
  queryMetric,
  queryProviderFingerprint,
  removeQueryInflightEntry,
  setQueryInflightEntry,
  touchQueryCache,
  type QueryCacheMetric,
  type QueryInflightEntry,
} from "./queryCache.ts";

/** One unresolved query text waiting for its embedding. 임베딩을 기다리는 미해결 쿼리 텍스트 하나. */
interface QueryMiss {
  key: string;
  text: string;
  indexes: number[];
}

/** One caller coalesced onto an in-flight query batch. 진행 중 쿼리 배치에 통합된 호출자 하나. */
interface QueryWaiter {
  index: number;
  key: string;
  promise: Promise<Map<string, number[]>>;
}

/** Shared state threaded through the query embedding pipeline. 쿼리 임베딩 파이프라인 전체에 스레드되는 공유 상태. */
interface QueryEmbeddingState {
  scope: string;
  metric: QueryCacheMetric;
  fingerprint: string;
  output: number[][];
  misses: Map<string, QueryMiss>;
  waiters: QueryWaiter[];
}

const OPENAI_EMBEDDING_URL = "https://api.openai.com/v1/embeddings";
const VOYAGE_EMBEDDINGS_URL =
  "https://api.voyageai.com/v1/contextualizedembeddings";
const OPENAI_EMBEDDING_MODELS: Record<string, string> = {
  ada: "text-embedding-ada-002",
  openai3small: "text-embedding-3-small",
  openai3large: "text-embedding-3-large",
};

/** Fetches a URL and parses its JSON body, falling back to raw text. URL을 가져와 JSON 본문을 파싱하고 실패 시 원문 텍스트를 쓰는 함수. */
export async function fetchJson(
  url: string,
  options?: RequestInit,
): Promise<JsonValue> {
  const response = await fetch(url, { ...options, redirect: "error" });
  const text = await response.text();
  const data: JsonValue | string = parseJsonValue(text) ?? text;
  if (!response.ok) {
    throw new Error(
      `Embedding HTTP ${response.status}: ${typeof data === "string" ? data : JSON.stringify(data)}`,
    );
  }
  return data;
}

const embeddingDataEnvelopeSchema = z.object({
  data: z.unknown().optional(),
});

const embeddingItemSchema = z.object({
  embedding: z.unknown().optional(),
});

/** Reads the `data` array out of an embedding response. 임베딩 응답에서 `data` 배열을 꺼내는 함수. */
function readEmbeddingDataArray(data: JsonValue): JsonValue[] {
  const parsed = embeddingDataEnvelopeSchema.safeParse(data);
  const items = parseJsonValue(parsed.success ? parsed.data.data : undefined);
  if (!Array.isArray(items)) {
    throw new Error("Embedding response has no data array");
  }
  return items;
}

/** Extracts one finite embedding vector from a response item. 응답 항목에서 유한 임베딩 벡터 하나를 추출하는 함수. */
function readEmbeddingVector(item: JsonValue): number[] {
  const parsed = embeddingItemSchema.safeParse(item);
  const values = parseJsonValue(
    parsed.success ? parsed.data.embedding : undefined,
  );
  if (!Array.isArray(values)) {
    throw new Error("Embedding response item has no embedding array");
  }
  const vector = values.flatMap((value): number[] => {
    const num = Number(value);
    return Number.isFinite(num) ? [num] : [];
  });
  if (vector.length !== values.length) {
    throw new Error("Embedding response item has a non-finite embedding");
  }
  return vector;
}

/** Resolves the endpoint URL, API model and key for a provider. 프로바이더별 엔드포인트 URL·API 모델·키를 결정하는 함수. */
function resolveEmbeddingEndpoint(
  model: HypaModel,
  config: HypaConfig,
): { url: string; apiModel: string | undefined; key: string } {
  if (model === "custom") {
    const custom = config.customEmbedding;
    if (!custom.url) {
      throw new Error("Custom model requires a Custom Server URL");
    }
    return {
      url: appendEmbeddingsPath(custom.url),
      apiModel: custom.model || undefined,
      key: custom.key,
    };
  }
  return {
    url: OPENAI_EMBEDDING_URL,
    apiModel: OPENAI_EMBEDDING_MODELS[model],
    key: config.supaMemoryKey,
  };
}

/** Requests document embeddings in batches of 50 texts. 50개 텍스트 단위로 문서 임베딩을 요청하는 함수. */
export async function embedRegular(
  texts: string[],
  config: HypaConfig,
): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (
    config.hypaModel === "voyageContext3" ||
    config.hypaModel === "voyageContext4"
  ) {
    const groups = await embedVoyageGroups(
      texts.map((text) => [text]),
      config,
      "document",
    );
    return groups.map((group) => group[0]);
  }
  const { url, apiModel, key } = resolveEmbeddingEndpoint(
    config.hypaModel,
    config,
  );
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (key) headers.authorization = `Bearer ${key}`;
  const output: number[][] = [];
  for (let offset = 0; offset < texts.length; offset += 50) {
    const data = await fetchJson(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        input: texts.slice(offset, offset + 50),
        ...(apiModel ? { model: apiModel } : {}),
      }),
    });
    for (const item of readEmbeddingDataArray(data)) {
      output.push(readEmbeddingVector(item));
    }
  }
  return output;
}

/** Splits contextual groups into Voyage-compatible batches. Voyage 호환 배치로 컨텍스트 그룹을 나누는 함수. */
function chunkVoyageGroups(groups: string[][]): string[][][] {
  const batches: string[][][] = [];
  let batch: string[][] = [];
  let chunkCount = 0;
  for (const group of groups) {
    if (
      batch.length > 0 &&
      (batch.length >= 1000 || chunkCount + group.length > 16000)
    ) {
      batches.push(batch);
      batch = [];
      chunkCount = 0;
    }
    batch.push(group);
    chunkCount += group.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/** Requests contextualized embeddings for grouped texts. 그룹화된 텍스트의 컨텍스트 임베딩을 요청하는 함수. */
export async function embedVoyageGroups(
  groups: string[][],
  config: HypaConfig,
  inputType: "document" | "query" = "document",
): Promise<number[][][]> {
  const isContext4 = config.hypaModel === "voyageContext4";
  const key = String(config.voyageApiKey || "").trim();
  if (!key) {
    throw new Error(
      `${isContext4 ? "Voyage Context 4" : "Voyage Context 3"} requires a Voyage API Key`,
    );
  }
  const output: number[][][] = [];
  for (const inputs of chunkVoyageGroups(groups)) {
    const data = await fetchJson(VOYAGE_EMBEDDINGS_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: isContext4 ? "voyage-context-4" : "voyage-context-3",
        inputs,
        input_type: inputType,
        ...(isContext4
          ? { output_dimension: 2048, output_dtype: "float" }
          : {}),
      }),
    });
    appendVoyageBatchGroups(output, readEmbeddingDataArray(data));
  }
  return output;
}

/** Appends one Voyage batch's parsed groups to the output. Voyage 배치의 파싱된 그룹을 출력에 추가하는 함수. */
function appendVoyageBatchGroups(
  output: number[][][],
  groupsData: JsonValue[],
): void {
  for (const group of groupsData) {
    const parsed = embeddingDataEnvelopeSchema.safeParse(group);
    const items = parseJsonValue(parsed.success ? parsed.data.data : undefined);
    if (!Array.isArray(items)) {
      throw new Error("Voyage embedding response has no data array");
    }
    output.push(items.map((item) => readEmbeddingVector(item)));
  }
}

/** Classifies each query text as cache hit, coalesced waiter or miss. 각 쿼리 텍스트를 캐시 적중·통합 대기·미스로 분류하는 함수. */
function classifyQueryTexts(
  state: QueryEmbeddingState,
  texts: string[],
): void {
  const epoch = queryCacheEpoch(state.scope);
  texts.forEach((text, index) => {
    const key = hash(`${state.scope}\0${state.fingerprint}\0query\0${text}`);
    const cached = getQueryCacheEntry(key);
    if (cached !== undefined) {
      state.metric.hits += 1;
      touchQueryCache(key, cached);
      state.output[index] = Array.from(cached.embedding);
      return;
    }
    const inflight = getQueryInflightPromise(key, state.scope, epoch);
    if (inflight !== undefined) {
      state.metric.coalesced += 1;
      state.waiters.push({ index, key, promise: inflight });
      return;
    }
    registerQueryMiss(state, key, text, index);
  });
}

/** Registers or extends a pending miss entry. 대기 중 미스 항목을 등록하거나 확장하는 함수. */
function registerQueryMiss(
  state: QueryEmbeddingState,
  key: string,
  text: string,
  index: number,
): void {
  let pending = state.misses.get(key);
  if (!pending) {
    pending = { key, text, indexes: [] };
    state.misses.set(key, pending);
    state.metric.misses += 1;
  } else {
    state.metric.coalesced += 1;
  }
  pending.indexes.push(index);
}

/** Fetches embeddings for pending misses and caches the vectors. 대기 중 미스에 대한 임베딩을 가져와 벡터를 캐시하는 함수. */
async function fetchQueryBatch(
  scope: string,
  pending: QueryMiss[],
  config: HypaConfig,
  epoch: number,
): Promise<Map<string, number[]>> {
  let vectors: number[][];
  if (
    config.hypaModel === "voyageContext3" ||
    config.hypaModel === "voyageContext4"
  ) {
    const groups = await embedVoyageGroups(
      pending.map((item) => [item.text]),
      config,
      "query",
    );
    vectors = groups.map((group) => group[0]);
  } else {
    vectors = await embedRegular(
      pending.map((item) => item.text),
      config,
    );
  }
  if (vectors.length !== pending.length) {
    throw new Error("Query embedding response length does not match request");
  }
  const byKey = new Map<string, number[]>();
  pending.forEach((item, position) => {
    const vector = vectors[position];
    if (queryCacheEpoch(scope) === epoch) {
      putQueryCache(item.key, scope, vector);
    }
    byKey.set(item.key, vector);
  });
  return byKey;
}

/** Resolves every pending miss through one coalesced batch request. 모든 대기 미스를 하나의 통합 배치 요청으로 해결하는 함수. */
async function resolveQueryMisses(
  state: QueryEmbeddingState,
  config: HypaConfig,
): Promise<void> {
  const pending = Array.from(state.misses.values());
  const epoch = queryCacheEpoch(state.scope);
  const batchPromise = fetchQueryBatch(
    state.scope,
    pending,
    config,
    epoch,
  );
  const inflightEntry: QueryInflightEntry = {
    scope: state.scope,
    epoch,
    promise: batchPromise,
  };
  for (const item of pending) {
    setQueryInflightEntry(item.key, inflightEntry);
  }
  try {
    const vectorsByKey = await batchPromise;
    for (const item of pending) {
      const vector = vectorsByKey.get(item.key);
      if (vector === undefined) continue;
      for (const index of item.indexes) {
        state.output[index] = Array.from(vector);
      }
    }
  } finally {
    for (const item of pending) {
      removeQueryInflightEntry(item.key, inflightEntry);
    }
  }
}

/** Applies coalesced waiter results into the output array. 통합된 대기 결과를 출력 배열에 적용하는 함수. */
async function resolveQueryWaiters(state: QueryEmbeddingState): Promise<void> {
  if (state.waiters.length === 0) return;
  const settled = await Promise.all(
    state.waiters.map(async (waiter) => ({
      waiter,
      vectorsByKey: await waiter.promise,
    })),
  );
  for (const { waiter, vectorsByKey } of settled) {
    const vector = vectorsByKey.get(waiter.key);
    if (vector === undefined) continue;
    state.output[waiter.index] = Array.from(vector);
  }
}

/** Computes cached and freshly embedded vectors for query texts. 쿼리 텍스트에 대해 캐시된 임베딩과 새 임베딩을 계산하는 함수. */
export async function embedQueries(
  scope: string,
  texts: string[],
  config: HypaConfig,
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const output: number[][] = [];
  output.length = texts.length;
  const state: QueryEmbeddingState = {
    scope,
    metric: queryMetric(scope),
    fingerprint: queryProviderFingerprint(config),
    output,
    misses: new Map(),
    waiters: [],
  };
  classifyQueryTexts(state, texts);
  if (state.misses.size > 0) await resolveQueryMisses(state, config);
  await resolveQueryWaiters(state);
  return state.output;
}