import {
  type memoryVector,
  type VectorArray,
  HypaProcesser,
  similarity,
} from "./hypamemory";
import {
  isContextModel,
  getContextProvider,
  type ContextualEmbeddingProvider,
} from "./contextualEmbedding";
import {
  createContextualChunkCacheKey,
  mapContextualChunkEmbeddings,
} from "./contextualEmbeddingCache";
import type {
  Summary,
  SummaryChunk,
} from "../../../../shared/protocol/domain/hypaV3Data.ts";

interface SummaryChunkVector {
  chunk: SummaryChunk;
  vector: memoryVector;
}

type ContextualCacheKeyFn = (
  text: string,
  groupTexts: string[],
  chunkIndex: number,
) => string;

/**
 * Groups summary chunks by their parent summary, preserving insertion order.
 * 요약 청크를 상위 요약별로 그룹화하며 삽입 순서를 보존합니다.
 */
function groupChunksBySummary(
  chunks: SummaryChunk[],
): Map<Summary, SummaryChunk[]> {
  const summaryGroups = new Map<Summary, SummaryChunk[]>();
  for (const chunk of chunks) {
    const group = summaryGroups.get(chunk.summary) || [];
    group.push(chunk);
    summaryGroups.set(chunk.summary, group);
  }

  return summaryGroups;
}

export class HypaProcesserEx extends HypaProcesser {
  // Maintain references to SummaryChunks and their associated memoryVectors
  // only for browser/contextual fallback. Node text indexes keep just chunks.
  summaryChunkVectors: SummaryChunkVector[] = [];
  private serverSummaryChunks: SummaryChunk[] | null = null;

  async addSummaryChunks(chunks: SummaryChunk[]): Promise<void> {
    await this.ensureSettings();
    if (isContextModel(this.model)) {
      await this.addSummaryChunksContextual(chunks);
      return;
    }

    const texts = chunks.map((chunk) => chunk.text);
    if (await this.prepareServerTextIndex(texts)) {
      this.serverSummaryChunks = chunks.slice();
      return;
    }
    await this.addText(texts);

    const newSummaryChunkVectors: SummaryChunkVector[] = [];
    for (const chunk of chunks) {
      const vector = this.vectors.find((v) => v.content === chunk.text);
      if (!vector) {
        throw new Error(
          `Failed to create vector for summary chunk:\n${chunk.text}`,
        );
      }

      newSummaryChunkVectors.push({ chunk, vector });
    }

    this.summaryChunkVectors.push(...newSummaryChunkVectors);
  }

  private async addSummaryChunksContextual(
    chunks: SummaryChunk[],
  ): Promise<void> {
    const provider = getContextProvider(this.model);
    if (!provider) {
      throw new Error(`No context provider for model: ${this.model}`);
    }

    const cacheKeyFor: ContextualCacheKeyFn = (
      text,
      groupTexts,
      chunkIndex,
    ) => {
      return createContextualChunkCacheKey(
        text,
        provider.getCacheKeySuffix(groupTexts),
        chunkIndex,
      );
    };

    const summaryGroups = groupChunksBySummary(chunks);
    const cacheState = await this.loadContextualCache(
      summaryGroups,
      cacheKeyFor,
    );

    if (cacheState.groupsToEmbed.length > 0) {
      await this.embedContextualGroups(
        provider,
        cacheState.groupsToEmbed,
        cacheKeyFor,
        cacheState.cachedVectors,
      );
    }

    this.storeContextualVectors(chunks, cacheState.cachedVectors);
  }

  /**
   * Loads cached contextual vectors per summary group, collecting groups that
   * still need embedding.
   * 요약 그룹별로 캐시된 컨텍스트 벡터를 로드하고, 임베딩이 필요한 그룹을
   * 수집합니다.
   */
  private async loadContextualCache(
    summaryGroups: Map<Summary, SummaryChunk[]>,
    cacheKeyFor: ContextualCacheKeyFn,
  ): Promise<{
    groupsToEmbed: SummaryChunk[][];
    cachedVectors: Map<SummaryChunk, memoryVector>;
  }> {
    const groupsToEmbed: SummaryChunk[][] = [];
    const cachedVectors = new Map<SummaryChunk, memoryVector>();

    for (const [, group] of summaryGroups) {
      const groupTexts = group.map((c) => c.text);
      const groupState = await this.loadGroupCache(
        group,
        groupTexts,
        cacheKeyFor,
      );

      if (groupState.allCached) {
        for (const [chunk, vector] of groupState.groupCache) {
          cachedVectors.set(chunk, vector);
        }
      } else groupsToEmbed.push(group);
    }

    return { groupsToEmbed, cachedVectors };
  }

  /**
   * Loads the per-group contextual vector cache from storage.
   * 저장소에서 그룹별 컨텍스트 벡터 캐시를 로드합니다.
   */
  private async loadGroupCache(
    group: SummaryChunk[],
    groupTexts: string[],
    cacheKeyFor: ContextualCacheKeyFn,
  ): Promise<{
    allCached: boolean;
    groupCache: Map<SummaryChunk, memoryVector>;
  }> {
    let allCached = true;
    const groupCache = new Map<SummaryChunk, memoryVector>();

    for (let chunkIndex = 0; chunkIndex < group.length; chunkIndex++) {
      const chunk = group[chunkIndex];
      const cached = await this.forage.getItem<memoryVector>(
        cacheKeyFor(chunk.text, groupTexts, chunkIndex),
      );
      if (cached) groupCache.set(chunk, cached);
      else allCached = false;
    }

    return { allCached, groupCache };
  }

  private async embedContextualGroups(
    provider: ContextualEmbeddingProvider,
    groupsToEmbed: SummaryChunk[][],
    cacheKeyFor: ContextualCacheKeyFn,
    cachedVectors: Map<SummaryChunk, memoryVector>,
  ): Promise<void> {
    const groups = groupsToEmbed.map((group) =>
      group.map((chunk) => chunk.text),
    );

    const results = await provider.embedDocumentGroups(groups);

    for (let i = 0; i < groupsToEmbed.length; i++) {
      const group = groupsToEmbed[i];
      const groupTexts = group.map((c) => c.text);
      const embeddings = results[i] ?? [];
      const groupVectors = mapContextualChunkEmbeddings(group, embeddings);

      for (let chunkIndex = 0; chunkIndex < group.length; chunkIndex++) {
        const chunk = group[chunkIndex];
        const vector = groupVectors.get(chunk);
        if (!vector) {
          throw new Error(
            `Failed to map contextual vector for summary chunk:\n${chunk.text}`,
          );
        }

        await this.forage.setItem(
          cacheKeyFor(chunk.text, groupTexts, chunkIndex),
          vector,
        );
        cachedVectors.set(chunk, vector);
      }
    }
  }

  private storeContextualVectors(
    chunks: SummaryChunk[],
    cachedVectors: Map<SummaryChunk, memoryVector>,
  ): void {
    for (const chunk of chunks) {
      const vector = cachedVectors.get(chunk);
      if (!vector) {
        throw new Error(
          `Failed to create vector for summary chunk:\n${chunk.text}`,
        );
      }

      this.vectors.push(vector);
      this.summaryChunkVectors.push({ chunk, vector });
    }
  }

  async similaritySearchScoredEx(
    query: string,
  ): Promise<[SummaryChunk, number][]> {
    const queryVector = (await this.getEmbeds(query))[0];

    if (this.serverSummaryChunks) {
      return await this.searchServerSummaryChunks(queryVector);
    }

    return this.searchLocalSummaryChunks(queryVector);
  }

  private async searchServerSummaryChunks(
    queryVector: VectorArray,
  ): Promise<[SummaryChunk, number][]> {
    const serverChunks = this.serverSummaryChunks;
    if (!serverChunks) return [];

    const scoredTexts = await this.similaritySearchVectorWithScore(
      queryVector,
    );
    const chunksByText = new Map<string, SummaryChunk[]>();
    for (const chunk of serverChunks) {
      const bucket = chunksByText.get(chunk.text) ?? [];
      bucket.push(chunk);
      chunksByText.set(chunk.text, bucket);
    }

    return scoredTexts.flatMap(
      ([text, score]): [SummaryChunk, number][] => {
        const chunk = chunksByText.get(text)?.shift();
        if (!chunk) return [];
        const pair: [SummaryChunk, number] = [chunk, score];
        return [pair];
      },
    );
  }

  private searchLocalSummaryChunks(
    queryVector: VectorArray,
  ): [SummaryChunk, number][] {
    const vectors = this.summaryChunkVectors;
    const results: [SummaryChunk, number][] = [];
    for (const scv of vectors) {
      results.push([scv.chunk, similarity(queryVector, scv.vector.embedding)]);
    }
    results.sort((a, b) => b[1] - a[1]);
    return results;
  }
}