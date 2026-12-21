import { DEFAULT_HYPA_MODEL, normalizeHypaModel } from "./hypamemory";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import localforage from "localforage";
import type { HypaModel } from "@risuai/protocol/domain/hypaModel.ts";
import {
  isContextModel,
  getContextProvider,
  type ContextualEmbeddingProvider,
} from "./contextualEmbedding";
import { TaskRateLimiter, TaskCanceledError } from "./taskRateLimiter";
import { forageStorage, globalFetch } from "src/ts/core/globalApi.svelte";
import type { GlobalFetchResult } from "src/ts/core/globalApi/network/shared.ts";
import { parseEmbeddingItem } from "./apiResponse";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";

import { appendLastPath } from "src/ts/util/util";
import { isNodeServer } from "src/ts/core/platform";
import { NodeStorage } from "src/ts/storage/files/nodeStorage";
import {
  vectorContentSignature,
  vectorDescriptorRevision,
} from "./vectorIndexSignature";

export interface HypaProcessorV2Options {
  model?: HypaModel;
  customEmbeddingUrl?: string;
  oaiKey?: string;
  rateLimiter?: TaskRateLimiter;
  serverIndexId?: string;
}

export interface EmbeddingText<TMetadata> {
  id: string;
  content: string;
  metadata?: TMetadata;
}

export interface EmbeddingResult<TMetadata> extends EmbeddingText<TMetadata> {
  embedding: EmbeddingVector;
}

export type EmbeddingVector = number[] | Float32Array;

type ResolvedHypaProcessorV2Options = Omit<
  HypaProcessorV2Options,
  "model" | "rateLimiter"
> & {
  model: HypaModel;
  rateLimiter: TaskRateLimiter;
};

interface EmbedLoadState<TMetadata> {
  resultMap: Map<string, EmbeddingResult<TMetadata>>;
  toEmbed: EmbeddingText<TMetadata>[];
  ctxGroups: Map<string, string[]>;
  saveToMemory: boolean;
}

const OPENAI_EMBEDDING_MODELS: Record<
  "ada" | "openai3small" | "openai3large",
  string
> = {
  ada: "text-embedding-ada-002",
  openai3small: "text-embedding-3-small",
  openai3large: "text-embedding-3-large",
};

export class HypaProcessorV2<TMetadata> {
  private static readonly LOG_PREFIX = "[HypaProcessorV2]";
  public readonly options: ResolvedHypaProcessorV2Options;
  private readonly requestedModel?: HypaModel;
  private readonly explicitCustomEmbeddingUrl?: string;
  private readonly explicitOaiKey?: string;
  private settingsLoaded = false;
  public progressCallback: (queuedCount: number) => void = () => {};
  public vectors: Map<string, EmbeddingResult<TMetadata>> = new Map();
  private forage: LocalForage = localforage.createInstance({
    name: "hypaVector",
  });
  private hypaCustomSettings: { url?: string; key?: string; model?: string } =
    {};
  private supaMemoryKey = "";

  public constructor(options?: HypaProcessorV2Options) {
    const opts = options ?? {};
    this.requestedModel = opts.model;
    this.explicitCustomEmbeddingUrl = opts.customEmbeddingUrl;
    this.explicitOaiKey = opts.oaiKey;
    this.options = {
      customEmbeddingUrl: opts.customEmbeddingUrl ?? "",
      oaiKey: opts.oaiKey ?? "",
      ...options,
      model: normalizeHypaModel(opts.model ?? DEFAULT_HYPA_MODEL),
      rateLimiter: opts.rateLimiter ?? new TaskRateLimiter(),
    };
  }

  /**
   * Loads embedding configuration lazily from SQL storage once per processor.
   * SQL 저장소에서 프로세서당 한 번 임베딩 설정을 지연 로드합니다.
   */
  private async ensureSettings(): Promise<void> {
    if (this.settingsLoaded) return;
    const sql = await getSqlStorage();
    const settings = await sql.setting.getMany([
      "hypaModel",
      "hypaCustomSettings",
      "supaMemoryKey",
    ]);
    this.options.model = normalizeHypaModel(
      this.requestedModel ?? settings.hypaModel ?? DEFAULT_HYPA_MODEL,
    );
    this.hypaCustomSettings = settings.hypaCustomSettings ?? {};
    this.supaMemoryKey = settings.supaMemoryKey ?? "";
    this.applyExplicitOverrides(
      settings.hypaCustomSettings?.url,
      settings.supaMemoryKey,
    );
    this.settingsLoaded = true;
  }

  /**
   * Applies stored overrides only when the caller did not provide explicit
   * values for the custom embedding URL or OpenAI key.
   * 호출자가 커스텀 임베딩 URL이나 OpenAI 키를 명시하지 않은 경우에만
   * 저장된 재정의값을 적용합니다.
   */
  private applyExplicitOverrides(
    storedUrl: string | undefined,
    storedKey: string | undefined,
  ): void {
    if (this.explicitCustomEmbeddingUrl === undefined) {
      this.options.customEmbeddingUrl = storedUrl?.trim() || "";
    }
    if (this.explicitOaiKey === undefined) {
      this.options.oaiKey = storedKey?.trim() || "";
    }
  }

  public async addTexts(ebdTexts: EmbeddingText<TMetadata>[]): Promise<void> {
    await this.ensureSettings();
    await this.getEmbeds(ebdTexts, true);
  }

  public async similaritySearchScored(
    query: string,
  ): Promise<[EmbeddingResult<TMetadata>, number][]> {
    const results = await this.similaritySearchScoredBatch([query]);
    return results[0];
  }

  public async similaritySearchScoredBatch(
    queries: string[],
  ): Promise<[EmbeddingResult<TMetadata>, number][][]> {
    if (queries.length === 0) return [];
    await this.ensureSettings();

    // Remove duplicate queries
    const uniqueQueries = Array.from(new Set(queries));

    // Convert queries to EmbeddingText array
    const ebdTexts: EmbeddingText<TMetadata>[] = uniqueQueries.map(
      (query, index) => ({
        id: `query-${index}`,
        content: query,
      }),
    );

    // Get query embeddings (don't save to memory)
    const ebdResults = await this.getEmbeds(ebdTexts, false);

    const serverScoredResults =
      await this.tryServerSimilaritySearch(ebdResults);
    if (serverScoredResults) {
      const serverResultMap = new Map<
        string,
        [EmbeddingResult<TMetadata>, number][]
      >();
      for (let i = 0; i < uniqueQueries.length; i++) {
        serverResultMap.set(uniqueQueries[i], serverScoredResults[i]);
      }

      return queries.map((query) => serverResultMap.get(query) ?? []);
    }

    const scoredResultsMap = new Map<
      string,
      [EmbeddingResult<TMetadata>, number][]
    >();

    // Calculate similarity for each unique query
    for (let i = 0; i < uniqueQueries.length; i++) {
      const ebdResult = ebdResults[i];

      const scoredVectors = Array.from(this.vectors.values())
        .map((vector): [EmbeddingResult<TMetadata>, number] => [
          vector,
          this.similarity(ebdResult.embedding, vector.embedding),
        ])
        .sort((a, b) => b[1] - a[1]);

      scoredResultsMap.set(uniqueQueries[i], scoredVectors);
    }

    return queries.map((query) => scoredResultsMap.get(query) ?? []);
  }

  private async getEmbeds(
    ebdTexts: EmbeddingText<TMetadata>[],
    saveToMemory: boolean = true,
  ): Promise<EmbeddingResult<TMetadata>[]> {
    if (ebdTexts.length === 0) return [];

    const state: EmbedLoadState<TMetadata> = {
      resultMap: new Map(),
      toEmbed: [],
      ctxGroups: new Map(),
      saveToMemory,
    };
    const ctxProvider = await this.prepareEmbedLoad(ebdTexts, state);

    if (state.toEmbed.length === 0) {
      return this.collectResults(ebdTexts, state);
    }

    // Chunking array
    const chunkSize = await this.getOptimalChunkSize();

    // Debug log for optimal chunk size
    console.debug(
      HypaProcessorV2.LOG_PREFIX,
      `Optimal chunk size for ${this.options.model}: ${chunkSize}`,
    );

    const chunks = this.chunkArray(state.toEmbed, chunkSize);

    if (ctxProvider && saveToMemory) {
      await this.embedContextually(ctxProvider, state);
    } else {
      // API model: Parallel processing
      await this.embedViaApi(chunks, state);
    }

    return this.collectResults(ebdTexts, state);
  }

  /**
   * Prepares context groups, loads cached embeddings, and requeues items
   * whose metadata group missed the cache; returns the context provider.
   * 컨텍스트 그룹을 준비하고 캐시된 임베딩을 로드하며, 메타데이터 그룹이
   * 캐시 미스인 항목을 다시 대기열에 넣습니다; 컨텍스트 프로바이더를 반환합니다.
   */
  private async prepareEmbedLoad(
    ebdTexts: EmbeddingText<TMetadata>[],
    state: EmbedLoadState<TMetadata>,
  ): Promise<ContextualEmbeddingProvider | null> {
    const ctxProvider = isContextModel(this.options.model)
      ? getContextProvider(this.options.model)
      : null;
    if (ctxProvider && state.saveToMemory) {
      this.buildContextGroups(ebdTexts, state);
    }

    await this.loadCachedEmbeddings(ebdTexts, state);

    if (ctxProvider && state.toEmbed.length > 0 && state.saveToMemory) {
      this.requeueContextItems(ebdTexts, state);
    }

    return ctxProvider;
  }

  private buildContextGroups(
    ebdTexts: EmbeddingText<TMetadata>[],
    state: EmbedLoadState<TMetadata>,
  ): void {
    const groups = new Map<
      TMetadata | undefined,
      EmbeddingText<TMetadata>[]
    >();
    for (const item of ebdTexts) {
      const g = groups.get(item.metadata) || [];
      g.push(item);
      groups.set(item.metadata, g);
    }
    for (const [, g] of groups) {
      const texts = g.map((item) => item.content);
      for (const item of g) state.ctxGroups.set(item.id, texts);
    }
  }

  private async loadCachedEmbeddings(
    ebdTexts: EmbeddingText<TMetadata>[],
    state: EmbedLoadState<TMetadata>,
  ): Promise<void> {
    const loadPromises = ebdTexts.map(async (item, index) => {
      const { id, content, metadata } = item;

      // Use if already in memory
      const existing = this.vectors.get(id);
      if (existing) {
        state.resultMap.set(id, existing);
        return;
      }

      try {
        const cached = await this.forage.getItem<EmbeddingResult<TMetadata>>(
          this.getCacheKey(content, state.ctxGroups.get(id)),
        );

        if (cached) {
          // Debug log for cache hit
          console.debug(
            HypaProcessorV2.LOG_PREFIX,
            `Cache hit for getting embedding ${index} with model ${this.options.model}`,
          );

          // Add metadata
          cached.metadata = metadata;

          // Save to memory
          if (state.saveToMemory) this.vectors.set(id, cached);

          state.resultMap.set(id, cached);
        } else state.toEmbed.push(item);
      } catch {
        state.toEmbed.push(item);
      }
    });

    await Promise.all(loadPromises);
  }

  private requeueContextItems(
    ebdTexts: EmbeddingText<TMetadata>[],
    state: EmbedLoadState<TMetadata>,
  ): void {
    const missMetadatas = new Set(
      state.toEmbed.map((item) => item.metadata).filter(Boolean),
    );

    const additionalItems = ebdTexts.filter(
      (item) =>
        item.metadata !== undefined &&
        missMetadatas.has(item.metadata) &&
        !state.toEmbed.some((e) => e.id === item.id),
    );

    for (const item of additionalItems) {
      state.resultMap.delete(item.id);
      if (this.vectors.has(item.id)) this.vectors.delete(item.id);
    }

    state.toEmbed.push(...additionalItems);
  }

  private collectResults(
    ebdTexts: EmbeddingText<TMetadata>[],
    state: EmbedLoadState<TMetadata>,
  ): EmbeddingResult<TMetadata>[] {
    return ebdTexts.map((item) => {
      const result = state.resultMap.get(item.id);
      if (!result) throw new Error(`Missing embedding for ${item.id}`);
      return result;
    });
  }

  private async embedContextually(
    ctxProvider: ContextualEmbeddingProvider,
    state: EmbedLoadState<TMetadata>,
  ): Promise<void> {
    const metadataGroups = new Map<
      TMetadata | undefined,
      EmbeddingText<TMetadata>[]
    >();
    for (const item of state.toEmbed) {
      const key = item.metadata;
      const group = metadataGroups.get(key) || [];
      group.push(item);
      metadataGroups.set(key, group);
    }

    const groupEntries = Array.from(metadataGroups.entries());
    const groups = groupEntries.map(([, group]) =>
      group.map((item) => item.content),
    );

    const results = await ctxProvider.embedDocumentGroups(groups);

    for (let i = 0; i < groupEntries.length; i++) {
      const [, group] = groupEntries[i];
      const embeddings = results[i];
      await this.saveContextualGroup(group, embeddings, state);
    }
  }

  private async saveContextualGroup(
    group: EmbeddingText<TMetadata>[],
    embeddings: EmbeddingVector[],
    state: EmbedLoadState<TMetadata>,
  ): Promise<void> {
    for (let j = 0; j < group.length; j++) {
      const { id, content, metadata } = group[j];
      const embedding = embeddings[j];

      const ebdResult: EmbeddingResult<TMetadata> = {
        id,
        content,
        embedding,
        metadata,
      };

      await this.forage.setItem(
        this.getCacheKey(content, state.ctxGroups.get(id)),
        {
          content,
          embedding,
        },
      );

      if (state.saveToMemory) this.vectors.set(id, ebdResult);

      state.resultMap.set(id, ebdResult);
    }
  }

  private async embedViaApi(
    chunks: EmbeddingText<TMetadata>[][],
    state: EmbedLoadState<TMetadata>,
  ): Promise<void> {
    const embeddingTasks = chunks.map((chunk) => {
      const contents = chunk.map((item) => item.content);

      return () => this.getAPIEmbeds(contents);
    });

    // Progress callback
    this.options.rateLimiter.taskQueueChangeCallback = this.progressCallback;

    const batchResult =
      await this.options.rateLimiter.executeBatch<EmbeddingVector[]>(
        embeddingTasks,
      );
    const errors: Error[] = [];

    const chunksSavePromises = batchResult.results.map(async (result, i) => {
      if (!result.success) {
        errors.push(
          result.error ??
            new Error("Embedding task failed without error details"),
        );
        return;
      }

      if (!result.data) {
        errors.push(new Error("No embeddings found in the response."));
        return;
      }

      await this.saveApiChunkResult(chunks[i], result.data, state);
    });

    await Promise.all(chunksSavePromises);

    // Throw major error if there are errors
    if (errors.length > 0) {
      const majorError =
        errors.find((error) => !(error instanceof TaskCanceledError)) ||
        errors[0];

      throw majorError;
    }
  }

  private async saveApiChunkResult(
    chunk: EmbeddingText<TMetadata>[],
    embeddings: EmbeddingVector[],
    state: EmbedLoadState<TMetadata>,
  ): Promise<void> {
    const savePromises = embeddings.map(async (embedding, j) => {
      const { id, content, metadata } = chunk[j];

      const ebdResult: EmbeddingResult<TMetadata> = {
        id,
        content,
        embedding,
        metadata,
      };

      // Save to DB
      await this.forage.setItem(this.getCacheKey(content), {
        content,
        embedding,
      });

      // Save to memory
      if (state.saveToMemory) this.vectors.set(id, ebdResult);

      state.resultMap.set(id, ebdResult);
    });

    await Promise.all(savePromises);
  }

  private async tryServerSimilaritySearch(
    queryResults: EmbeddingResult<TMetadata>[],
  ): Promise<[EmbeddingResult<TMetadata>, number][][] | null> {
    if (!this.options.serverIndexId || isContextModel(this.options.model)) {
      return null;
    }
    if (!isNodeServer || !(forageStorage.realStorage instanceof NodeStorage)) {
      return null;
    }

    const indexId = [
      this.options.serverIndexId,
      this.options.model,
      this.options.model === "custom" ? this.options.customEmbeddingUrl : "",
      this.options.model === "custom"
        ? this.hypaCustomSettings.model?.trim() || ""
        : "",
    ].join("|");
    const vectors = Array.from(this.vectors.values());

    try {
      const storage = forageStorage.realStorage;
      await this.upsertMissingServerVectors(storage, indexId, vectors);
      const ranked = await storage.vectorIndexSearch(
        indexId,
        queryResults.map((result) => Array.from(result.embedding)),
      );
      return ranked.map((rows) => this.rankServerRows(rows));
    } catch (error) {
      console.warn(
        `${HypaProcessorV2.LOG_PREFIX} Server vector search failed; using browser fallback`,
        error,
      );
      return null;
    }
  }

  private async upsertMissingServerVectors(
    storage: NodeStorage,
    indexId: string,
    vectors: EmbeddingResult<TMetadata>[],
  ): Promise<void> {
    const descriptors = vectors.map((vector) => ({
      id: vector.id,
      signature: vectorContentSignature(vector.content),
    }));
    const revision = vectorDescriptorRevision(descriptors);

    const revisionStatus = await storage.vectorIndexStatus(
      indexId,
      undefined,
      revision,
    );
    const status = revisionStatus.ready
      ? revisionStatus
      : await storage.vectorIndexStatus(indexId, descriptors, revision);
    if (status.missingIds.length === 0) return;

    const missing = new Set(status.missingIds);
    await storage.vectorIndexUpsert(
      indexId,
      vectors
        .filter((vector) => missing.has(vector.id))
        .map((vector) => ({
          id: vector.id,
          signature: vectorContentSignature(vector.content),
          embedding: Array.from(vector.embedding),
        })),
    );
  }

  private rankServerRows(
    rows: [string, number][],
  ): [EmbeddingResult<TMetadata>, number][] {
    const results: [EmbeddingResult<TMetadata>, number][] = [];
    for (const [id, score] of rows) {
      const vector = this.vectors.get(id);
      if (vector) {
        const pair: [EmbeddingResult<TMetadata>, number] = [vector, score];
        results.push(pair);
      }
    }
    return results;
  }

  private similarity(a: EmbeddingVector, b: EmbeddingVector): number {
    let dot = 0;
    let magA = 0;
    let magB = 0;

    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      magA += a[i] * a[i];
      magB += b[i] * b[i];
    }

    return dot / (Math.sqrt(magA) * Math.sqrt(magB));
  }

  private getCacheKey(content: string, contextTexts?: string[]): string {
    const customModel = this.hypaCustomSettings.model?.trim();
    const suffix =
      this.options.model === "custom" && customModel
        ? `-${customModel}`
        : "";

    const ctxProvider = isContextModel(this.options.model)
      ? getContextProvider(this.options.model)
      : null;
    const ctxSuffix = ctxProvider
      ? ctxProvider.getCacheKeySuffix(contextTexts)
      : "";

    return `${content}|${this.options.model}${suffix}${ctxSuffix}`;
  }

  private getOptimalChunkSize(): number {
    return 50;
  }

  private chunkArray<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = [];

    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }

    return chunks;
  }

  private async getAPIEmbeds(contents: string[]): Promise<EmbeddingVector[]> {
    const model = this.options.model;
    if (isContextModel(model)) {
      const provider = getContextProvider(model);
      if (!provider) {
        throw new Error(`No context provider for model: ${model}`);
      }
      return await provider.embedQueries(contents);
    }

    if (model === "custom") {
      const response = await this.fetchCustomAPIEmbeds(contents);
      return this.parseAPIEmbeddingResponse(response);
    }

    if (
      model === "ada" ||
      model === "openai3small" ||
      model === "openai3large"
    ) {
      const response = await this.fetchOpenAIAPIEmbeds(contents, model);
      return this.parseAPIEmbeddingResponse(response);
    }

    throw new Error(`Unsupported model: ${model}`);
  }

  private async fetchCustomAPIEmbeds(
    contents: string[],
  ): Promise<GlobalFetchResult> {
    if (!this.options.customEmbeddingUrl) {
      throw new Error("Custom model requires a Custom Server URL");
    }

    const customEmbeddingUrl = this.options.customEmbeddingUrl;
    const replaceUrl = customEmbeddingUrl.endsWith("/embeddings")
      ? customEmbeddingUrl
      : appendLastPath(customEmbeddingUrl, "embeddings");
    const customKey = this.hypaCustomSettings.key?.trim();
    const customModel = this.hypaCustomSettings.model?.trim();

    const fetchArgs = {
      headers: {
        ...(customKey ? { Authorization: "Bearer " + customKey } : {}),
      },
      body: {
        input: contents,
        ...(customModel ? { model: customModel } : {}),
      },
    };

    return await globalFetch(replaceUrl, fetchArgs);
  }

  private async fetchOpenAIAPIEmbeds(
    contents: string[],
    model: "ada" | "openai3small" | "openai3large",
  ): Promise<GlobalFetchResult> {
    return await globalFetch("https://api.openai.com/v1/embeddings", {
      headers: {
        Authorization:
          "Bearer " +
          ((this.options.oaiKey ?? "").trim() || this.supaMemoryKey.trim()),
      },
      body: {
        input: contents,
        model: OPENAI_EMBEDDING_MODELS[model],
      },
    });
  }

  private parseAPIEmbeddingResponse(
    response: GlobalFetchResult,
  ): EmbeddingVector[] {
    if (!response.ok) {
      throw new Error(JSON.stringify(response.data));
    }

    const root = parseJsonObject(response.data);
    const items = root ? root["data"] : undefined;
    if (!Array.isArray(items)) {
      throw new Error(JSON.stringify(response.data));
    }

    const embeddings: EmbeddingVector[] = [];
    for (const item of items) {
      const embedding = parseEmbeddingItem(item);
      if (!embedding) {
        throw new Error("No embeddings found in the response.");
      }

      embeddings.push(embedding);
    }

    return embeddings;
  }
}