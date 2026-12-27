import {
  checkVectorIndexRevision,
  searchVectorIndex,
  syncVectorIndex,
  upsertVectorIndex,
} from "../../util/vectorIndex.ts";
import type { HypaConfig } from "./types.ts";
import { embedQueries, embedRegular, embedVoyageGroups } from "./embeddings.ts";
import { hash } from "./queryCache.ts";

/** One indexed document descriptor. 인덱싱된 문서 서술자 하나. */
interface VectorDescriptor {
  id: string;
  signature: string;
}

/** One vector entry pending upsert. 업sert 대기 중인 벡터 항목 하나. */
interface VectorUpsertEntry {
  id: string;
  signature: string;
  embedding: number[];
}

/** Input bundle for a ranking call. 순위 계산 호출의 입력 묶음. */
export interface RankDocumentsInput {
  scope: string;
  indexId: string;
  documents: string[];
  queries: string[];
  config: HypaConfig;
  metric: "dot" | "cosine";
  topK?: number | null;
  contextualGroups?: number[][] | null;
}

/** Parameters for preparing the scoped vector index. 스코프 벡터 인덱스 준비를 위한 매개변수 묶음. */
interface PrepareIndexParams {
  scope: string;
  indexId: string;
  documents: string[];
  config: HypaConfig;
  contextualGroups: number[][] | null;
}

/** Parameters for embedding documents missing from the index. 인덱스에 없는 문서의 임베딩을 위한 매개변수 묶음. */
interface MissingEmbeddingParams {
  scopedId: string;
  missing: Set<number>;
  documents: string[];
  descriptors: VectorDescriptor[];
  config: HypaConfig;
  contextualGroups: number[][] | null;
}

/** Computes a revision hash over descriptor signatures. 서술자 시그니처 전체에 대한 리비전 해시를 계산하는 함수. */
function descriptorRevision(descriptors: VectorDescriptor[]): string {
  return hash(
    descriptors.map((item) => `${item.id}:${item.signature}`).join("\n"),
  );
}

/** Maps each document index to its joined contextual group text. 각 문서 인덱스를 연결된 컨텍스트 그룹 텍스트에 매핑하는 함수. */
function buildContextMap(
  documents: string[],
  contextualGroups: number[][] | null,
): Map<number, string> {
  const contextByIndex = new Map<number, string>();
  if (!contextualGroups) return contextByIndex;
  for (const indexes of contextualGroups) {
    const context = indexes.map((index) => documents[index]).join("\0");
    for (const index of indexes) contextByIndex.set(index, context);
  }
  return contextByIndex;
}

/** Embeds missing documents as whole contextual groups. 누락 문서를 컨텍스트 그룹 단위로 임베딩하는 함수. */
async function embedMissingVoyageGroups(
  params: MissingEmbeddingParams,
): Promise<VectorUpsertEntry[]> {
  const entries: VectorUpsertEntry[] = [];
  for (const indexes of params.contextualGroups ?? []) {
    if (!indexes.some((index) => params.missing.has(index))) continue;
    const vectors = (
      await embedVoyageGroups(
        [indexes.map((index) => params.documents[index])],
        params.config,
        "document",
      )
    )[0];
    indexes.forEach((index, position) => {
      if (!params.missing.has(index)) return;
      entries.push({
        id: String(index),
        signature: params.descriptors[index].signature,
        embedding: vectors[position],
      });
    });
  }
  return entries;
}

/** Embeds missing documents as a flat sorted list. 누락 문서를 정렬된 평면 목록으로 임베딩하는 함수. */
async function embedMissingFlat(
  params: MissingEmbeddingParams,
): Promise<VectorUpsertEntry[]> {
  const indexes = [...params.missing].sort((a, b) => a - b);
  const vectors = await embedRegular(
    indexes.map((index) => params.documents[index]),
    params.config,
  );
  return indexes.map((index, position) => ({
    id: String(index),
    signature: params.descriptors[index].signature,
    embedding: vectors[position],
  }));
}

/** Collects upsert entries for every document missing from the index. 인덱스에 없는 모든 문서의 업sert 항목을 모으는 함수. */
async function collectMissingEntries(
  params: MissingEmbeddingParams,
): Promise<VectorUpsertEntry[]> {
  if (
    (params.config.hypaModel === "voyageContext3" ||
      params.config.hypaModel === "voyageContext4") &&
    params.contextualGroups
  ) {
    return embedMissingVoyageGroups(params);
  }
  return embedMissingFlat(params);
}

/** Upserts entries in chunks of 64 to respect index limits. 인덱스 한계를 준수하며 64개 단위로 업sert하는 함수. */
function upsertEntriesInChunks(
  scopedId: string,
  entries: VectorUpsertEntry[],
): void {
  for (let offset = 0; offset < entries.length; offset += 64) {
    upsertVectorIndex(scopedId, entries.slice(offset, offset + 64));
  }
}

/** Prepares (and returns the scoped id of) the vector index for documents. 문서용 벡터 인덱스를 준비하고 스코프 id를 반환하는 함수. */
async function prepareIndex(params: PrepareIndexParams): Promise<string> {
  const { scope, indexId, documents, config, contextualGroups } = params;
  const scopedId = `${scope}:hypa:${indexId}:${config.hypaModel}`;
  const contextByIndex = buildContextMap(documents, contextualGroups);
  const descriptors: VectorDescriptor[] = documents.map((text, index) => ({
    id: String(index),
    signature: hash(`${text}\0${contextByIndex.get(index) || ""}`),
  }));
  const revision = descriptorRevision(descriptors);
  const cached = checkVectorIndexRevision(scopedId, revision);
  const status = cached.ready
    ? cached
    : syncVectorIndex(scopedId, descriptors, revision);
  if (status.missingIds.length === 0) return scopedId;
  const entries = await collectMissingEntries({
    scopedId,
    missing: new Set(status.missingIds.map(Number)),
    documents,
    descriptors,
    config,
    contextualGroups,
  });
  upsertEntriesInChunks(scopedId, entries);
  return scopedId;
}

/** Ranks documents per query, returning index/score rows. 쿼리별 문서 순위를 인덱스/점수 행으로 반환하는 함수. */
export async function rankDocuments(
  input: RankDocumentsInput,
): Promise<number[][][]> {
  const { scope, indexId, documents, queries, config } = input;
  if (documents.length === 0 || queries.length === 0) {
    return queries.map(() => []);
  }
  const scopedId = await prepareIndex({
    scope,
    indexId,
    documents,
    config,
    contextualGroups: input.contextualGroups ?? null,
  });
  const queryVectors = await embedQueries(scope, queries, config);
  const results = searchVectorIndex(scopedId, queryVectors, input.metric, input.topK ?? null);
  if (!results) return queries.map(() => []);
  return results.map((rows) =>
    rows.map(([id, score]) => [Number(id), score]),
  );
}