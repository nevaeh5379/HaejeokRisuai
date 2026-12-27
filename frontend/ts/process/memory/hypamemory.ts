import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import localforage from "localforage";
import { forageStorage, globalFetch } from "src/ts/core/globalApi.svelte";
import type { GlobalFetchResult } from "src/ts/core/globalApi/network/shared.ts";
import { appendLastPath } from "src/ts/util/util";

import { isContextModel, getContextProvider } from "./contextualEmbedding";
import { parseEmbeddingVectors } from "./apiResponse";
import { isNodeServer } from "src/ts/core/platform";
import { NodeStorage } from "src/ts/storage/files/nodeStorage";
import {
  vectorContentSignature,
  vectorDescriptorRevision,
  vectorTextRevision,
} from "./vectorIndexSignature";

import type { HypaModel } from "../../../../shared/protocol/domain/hypaModel.ts";
import type { VectorIndexSearchResult } from "../../../../shared/protocol/compute.ts";
export const DEFAULT_HYPA_MODEL: HypaModel = "openai3small";
const EMBEDDING_CACHE_BATCH_SIZE = 128;

const SUPPORTED_HYPA_MODELS = [
  "custom",
  "ada",
  "openai3small",
  "openai3large",
  "voyageContext3",
  "voyageContext4",
] as const;

const OPENAI_EMBEDDING_MODELS: Record<
  "ada" | "openai3small" | "openai3large",
  string
> = {
  ada: "text-embedding-ada-002",
  openai3small: "text-embedding-3-small",
  openai3large: "text-embedding-3-large",
};

export function normalizeHypaModel(model: unknown): HypaModel {
  if (typeof model === "string") {
    const found = SUPPORTED_HYPA_MODELS.find(
      (candidate) => candidate === model,
    );
    if (found) return found;
  }

  return DEFAULT_HYPA_MODEL;
}

export class HypaProcesser {
  oaikey: string = "";
  vectors: memoryVector[];
  forage: LocalForage;
  model: HypaModel;
  customEmbeddingUrl: string;
  serverIndexId?: string;
  private serverIndexedContents: string[] | null = null;
  private requestedModel: HypaModel | "auto";
  private explicitCustomEmbeddingUrl?: string;
  private hypaCustomSettings: { url?: string; key?: string; model?: string } =
    {};
  private supaMemoryKey = "";
  private settingsLoaded = false;

  constructor(
    model: HypaModel | "auto" = "auto",
    customEmbeddingUrl?: string,
    serverIndexId?: string,
  ) {
    this.forage = localforage.createInstance({
      name: "hypaVector",
    });
    this.vectors = [];
    this.requestedModel = model;
    this.model = normalizeHypaModel(
      model === "auto" ? DEFAULT_HYPA_MODEL : model,
    );
    this.explicitCustomEmbeddingUrl = customEmbeddingUrl?.trim() || undefined;
    this.customEmbeddingUrl = this.explicitCustomEmbeddingUrl ?? "";
    this.serverIndexId = serverIndexId;
  }

  /**
   * Loads embedding configuration lazily from SQL storage once per processor.
   * SQL 저장소에서 프로세서당 한 번 임베딩 설정을 지연 로드함.
   */
  protected async ensureSettings(): Promise<void> {
    if (this.settingsLoaded) return;
    const sql = await getSqlStorage();
    const settings = await sql.setting.getMany([
      "hypaModel",
      "hypaCustomSettings",
      "supaMemoryKey",
    ]);
    this.model = normalizeHypaModel(
      this.requestedModel === "auto"
        ? (settings.hypaModel ?? DEFAULT_HYPA_MODEL)
        : this.requestedModel,
    );
    if (!this.explicitCustomEmbeddingUrl) {
      this.customEmbeddingUrl = settings.hypaCustomSettings?.url.trim() || "";
    }
    this.hypaCustomSettings = settings.hypaCustomSettings ?? {};
    this.supaMemoryKey = settings.supaMemoryKey ?? "";
    this.settingsLoaded = true;
  }

  async embedDocuments(texts: string[]): Promise<VectorArray[]> {
    const subPrompts = chunkArray(texts, 50);

    const embeddings: VectorArray[] = [];

    for (let i = 0; i < subPrompts.length; i += 1) {
      const input = subPrompts[i];

      const data = await this.getEmbeds(input, "document");

      embeddings.push(...data);
    }

    return embeddings;
  }

  async getEmbeds(
    input: string[] | string,
    inputType: "query" | "document" = "query",
  ): Promise<VectorArray[]> {
    await this.ensureSettings();
    if (isContextModel(this.model)) {
      return await this.getEmbedsFromContextProvider(input, inputType);
    }

    const response = await this.fetchEmbeddingResponse(input);
    if (!response.ok) throw new Error(JSON.stringify(response.data));

    const vectors = parseEmbeddingVectors(response.data);
    if (!vectors) throw new Error(JSON.stringify(response.data));

    return vectors;
  }

  private async getEmbedsFromContextProvider(
    input: string[] | string,
    inputType: "query" | "document",
  ): Promise<VectorArray[]> {
    const provider = getContextProvider(this.model);
    if (!provider) {
      throw new Error(`No context provider for model: ${this.model}`);
    }
    const inputs: string[] = Array.isArray(input) ? input : [input];
    if (inputType === "query") return await provider.embedQueries(inputs);

    const groups = inputs.map((s) => [s]);
    const results = await provider.embedDocumentGroups(groups);
    return results.map((group) => group[0]);
  }

  private async fetchEmbeddingResponse(
    input: string[] | string,
  ): Promise<GlobalFetchResult> {
    if (this.model === "custom") {
      return await this.fetchCustomEmbeddings(input);
    }
    const model = this.model;
    if (
      model === "ada" ||
      model === "openai3small" ||
      model === "openai3large"
    ) {
      return await this.fetchOpenAIEmbeddings(input, model);
    }

    throw new Error(`Unsupported model: ${this.model}`);
  }

  private async fetchCustomEmbeddings(
    input: string[] | string,
  ): Promise<GlobalFetchResult> {
    if (!this.customEmbeddingUrl) {
      throw new Error("Custom model requires a Custom Server URL");
    }

    const customEmbeddingUrl = this.customEmbeddingUrl;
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
        input: input,
        ...(customModel ? { model: customModel } : {}),
      },
    };

    return await globalFetch(replaceUrl.toString(), fetchArgs);
  }

  private async fetchOpenAIEmbeddings(
    input: string[] | string,
    model: "ada" | "openai3small" | "openai3large",
  ): Promise<GlobalFetchResult> {
    return await globalFetch("https://api.openai.com/v1/embeddings", {
      headers: {
        Authorization:
          "Bearer " + (this.oaikey.trim() || this.supaMemoryKey.trim()),
      },
      body: {
        input: input,
        model: OPENAI_EMBEDDING_MODELS[model],
      },
    });
  }

  async testText(text: string) {
    await this.ensureSettings();
    const forageResult = await this.forage.getItem<number[]>(text);
    if (forageResult) return forageResult;

    const vec = (await this.embedDocuments([text]))[0];
    await this.forage.setItem(text, vec);
    return vec;
  }

  private getEmbeddingCacheKey(text: string): string {
    const customModel = this.hypaCustomSettings.model?.trim();
    const suffix =
      this.model === "custom" && customModel ? `-${customModel}` : "";
    return text + "|" + this.model + suffix;
  }

  private getServerVectorIndexId(): string | null {
    if (!this.serverIndexId || isContextModel(this.model)) return null;
    const customModel =
      this.model === "custom" ? this.hypaCustomSettings.model?.trim() || "" : "";
    return [
      this.serverIndexId,
      this.model,
      this.model === "custom" ? this.customEmbeddingUrl : "",
      customModel,
    ].join("|");
  }

  private async loadCachedVectors(
    texts: string[],
  ): Promise<Array<memoryVector | null>> {
    await this.ensureSettings();
    const results: Array<memoryVector | null> = [];
    for (
      let offset = 0;
      offset < texts.length;
      offset += EMBEDDING_CACHE_BATCH_SIZE
    ) {
      const batch = texts.slice(offset, offset + EMBEDDING_CACHE_BATCH_SIZE);
      const loaded = await Promise.all(
        batch.map((text) =>
          this.forage.getItem<memoryVector>(this.getEmbeddingCacheKey(text)),
        ),
      );
      results.push(...loaded);
    }
    return results;
  }

  private async saveCachedVectors(vectors: memoryVector[]): Promise<void> {
    await this.ensureSettings();
    for (
      let offset = 0;
      offset < vectors.length;
      offset += EMBEDDING_CACHE_BATCH_SIZE
    ) {
      const batch = vectors.slice(offset, offset + EMBEDDING_CACHE_BATCH_SIZE);
      await Promise.all(
        batch.map((vector) =>
          this.forage.setItem(
            this.getEmbeddingCacheKey(vector.content),
            vector,
          ),
        ),
      );
    }
  }

  async addText(texts: string[]) {
    const cached = await this.loadCachedVectors(texts);
    for (const item of cached) {
      if (!item) continue;
      item.alreadySaved = true;
      this.vectors.push(item);
    }

    const existingContents = new Set(
      this.vectors.map((vector) => vector.content),
    );
    const pendingTexts = texts.filter(
      (text) => !existingContents.has(text),
    );
    if (pendingTexts.length === 0) return;

    const vectors = await this.embedDocuments(pendingTexts);
    const memoryVectors: memoryVector[] = vectors.map((embedding, index) => ({
      content: pendingTexts[index],
      embedding,
    }));
    await this.saveCachedVectors(memoryVectors);
    this.vectors = memoryVectors.concat(this.vectors);
  }

  /**
   * Prepares a Node-side text vector index without materializing every cached
   * embedding in browser memory. Only vectors missing from the server index are
   * read from IndexedDB or requested from the embedding API.
   * 브라우저 메모리에 모든 캐시된 임베딩을 적재하지 않고 Node 측 텍스트 벡터
   * 인덱스를 준비함. 서버 인덱스에 없는 벡터만 IndexedDB에서 읽거나 임베딩
   * API로 요청함.
   */
  async prepareServerTextIndex(texts: string[]): Promise<boolean> {
    await this.ensureSettings();
    if (!isNodeServer || !(forageStorage.realStorage instanceof NodeStorage)) {
      return false;
    }

    const indexId = this.getServerVectorIndexId();
    if (!indexId) return false;

    const revision = vectorTextRevision(texts);

    try {
      const storage = forageStorage.realStorage;
      const revisionStatus = await storage.vectorIndexStatus(
        indexId,
        undefined,
        revision,
      );
      if (revisionStatus.ready) {
        this.serverIndexedContents = texts.slice();
        return true;
      }
      const descriptors = texts.map((text, index) => ({
        id: String(index),
        signature: vectorContentSignature(text),
      }));
      const status = await storage.vectorIndexStatus(
        indexId,
        descriptors,
        revision,
      );
      if (status.missingIds.length > 0) {
        await this.upsertMissingTextVectors(
          storage,
          indexId,
          texts,
          status.missingIds,
        );
      }

      this.serverIndexedContents = texts.slice();
      return true;
    } catch (error) {
      console.warn(
        "[HypaProcesser] Failed to prepare server text index; using browser vectors",
        error,
      );
      this.serverIndexedContents = null;
      return false;
    }
  }

  private async upsertMissingTextVectors(
    storage: NodeStorage,
    indexId: string,
    texts: string[],
    missingIds: string[],
  ): Promise<void> {
    const missing = missingIds
      .map((id) => ({ id, index: Number(id) }))
      .filter(
        (entry) =>
          Number.isSafeInteger(entry.index) &&
          entry.index >= 0 &&
          entry.index < texts.length,
      );
    const uniqueTexts = [
      ...new Set(missing.map((entry) => texts[entry.index])),
    ];
    const embeddingByText = await this.loadEmbeddingsByText(uniqueTexts);

    await storage.vectorIndexUpsert(
      indexId,
      missing.map((entry) => {
        const content = texts[entry.index];
        const embedding = embeddingByText.get(content);
        if (!embedding) {
          throw new Error(
            `Missing embedding for vector index entry ${entry.id}`,
          );
        }

        return {
          id: entry.id,
          signature: vectorContentSignature(content),
          embedding: Array.from(embedding),
        };
      }),
    );
  }

  /**
   * Loads embeddings for the given texts from cache, embedding the uncached
   * remainder through the configured provider.
   * 주어진 텍스트의 임베딩을 캐시에서 로드하고, 캐시에 없는 나머지는
   * 설정된 제공자로 임베딩함.
   */
  private async loadEmbeddingsByText(
    uniqueTexts: string[],
  ): Promise<Map<string, VectorArray>> {
    const cached = await this.loadCachedVectors(uniqueTexts);
    const embeddingByText = new Map<string, VectorArray>();
    const uncachedTexts: string[] = [];

    for (let i = 0; i < uniqueTexts.length; i++) {
      const vector = cached[i];
      if (vector && vector.embedding.length > 0) {
        embeddingByText.set(uniqueTexts[i], vector.embedding);
      } else uncachedTexts.push(uniqueTexts[i]);
    }

    if (uncachedTexts.length > 0) {
      const embeddings = await this.embedDocuments(uncachedTexts);
      const generated = uncachedTexts.map((content, index) => ({
        content,
        embedding: embeddings[index],
      }));
      await this.saveCachedVectors(generated);
      for (const vector of generated) {
        embeddingByText.set(vector.content, vector.embedding);
      }
    }

    return embeddingByText;
  }

  async similaritySearch(query: string, topK?: number) {
    const results = await this.similaritySearchVectorWithScore(
      (await this.getEmbeds(query))[0],
      topK,
    );
    return results.map((result) => result[0]);
  }

  async similaritySearchScored(query: string, topK?: number) {
    return await this.similaritySearchVectorWithScore(
      (await this.getEmbeds(query))[0],
      topK,
    );
  }

  protected async similaritySearchVectorWithScore(
    query: VectorArray,
    topK?: number,
  ): Promise<[string, number][]> {
    const serverResult = await this.tryServerSimilaritySearch(query, topK);
    if (serverResult) return serverResult;

    const memoryVectors = this.vectors;
    const sim = similarity;
    const ranked: [string, number][] = [];
    for (let i = 0; i < memoryVectors.length; i++) {
      const vector = memoryVectors[i];
      ranked.push([vector.content, sim(query, vector.embedding)]);
    }
    ranked.sort((a, b) => b[1] - a[1]);
    return topK && topK < ranked.length ? ranked.slice(0, topK) : ranked;
  }

  private async tryServerSimilaritySearch(
    query: VectorArray,
    topK?: number,
  ): Promise<[string, number][] | null> {
    await this.ensureSettings();
    if (!isNodeServer || !(forageStorage.realStorage instanceof NodeStorage)) {
      return null;
    }

    const indexId = this.getServerVectorIndexId();
    if (!indexId) return null;

    try {
      const storage = forageStorage.realStorage;
      if (this.serverIndexedContents) {
        const ranked = await storage.vectorIndexSearch(
          indexId,
          [Array.from(query)],
          "dot",
          topK,
        );
        return this.rankServerIndexedResults(ranked);
      }

      await this.upsertMissingBrowserVectors(storage, indexId);
      const ranked = await storage.vectorIndexSearch(
        indexId,
        [Array.from(query)],
        "dot",
        topK,
      );
      return this.rankBrowserVectorResults(ranked);
    } catch (error) {
      console.warn(
        "[HypaProcesser] Server vector search failed; using browser fallback",
        error,
      );
      if (this.serverIndexedContents && this.vectors.length === 0) {
        const fallbackTexts = this.serverIndexedContents;
        this.serverIndexedContents = null;
        await this.addText(fallbackTexts);
      }
      return null;
    }
  }

  private async upsertMissingBrowserVectors(
    storage: NodeStorage,
    indexId: string,
  ): Promise<void> {
    const descriptors = this.vectors.map((vector, index) => ({
      id: String(index),
      signature: vectorContentSignature(vector.content),
    }));
    const status = await storage.vectorIndexStatus(
      indexId,
      descriptors,
      vectorDescriptorRevision(descriptors),
    );
    if (status.missingIds.length === 0) return;

    const missing = new Set(status.missingIds);
    await storage.vectorIndexUpsert(
      indexId,
      this.vectors.flatMap((vector, index) =>
        missing.has(String(index))
          ? [
              {
                id: String(index),
                signature: vectorContentSignature(vector.content),
                embedding: Array.from(vector.embedding),
              },
            ]
          : [],
      ),
    );
  }

  private rankServerIndexedResults(
    ranked: VectorIndexSearchResult,
  ): [string, number][] {
    const indexed = this.serverIndexedContents;
    const rows = ranked.length > 0 ? ranked[0] : [];
    const results: [string, number][] = [];
    for (const [id, score] of rows) {
      const position = Number(id);
      const content: string | undefined =
        indexed !== null && position >= 0 && position < indexed.length
          ? indexed[position]
          : undefined;
      if (content !== undefined) {
        const pair: [string, number] = [content, score];
        results.push(pair);
      }
    }
    return results;
  }

  private rankBrowserVectorResults(
    ranked: VectorIndexSearchResult,
  ): [string, number][] {
    const rows = ranked.length > 0 ? ranked[0] : [];
    const results: [string, number][] = [];
    for (const [id, score] of rows) {
      const position = Number(id);
      const vector: memoryVector | undefined =
        position >= 0 && position < this.vectors.length
          ? this.vectors[position]
          : undefined;
      if (vector !== undefined) {
        const pair: [string, number] = [vector.content, score];
        results.push(pair);
      }
    }
    return results;
  }

  similarityCheck(query1: number[], query2: number[]) {
    return similarity(query1, query2);
  }
}

export function similarity(a: VectorArray, b: VectorArray) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];

  return dot;
}

export function cosineSimilarity(a: VectorArray, b: VectorArray): number {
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

export function contextHash(texts: string[]): string {
  let h = 0x811c9dc5;
  const s = texts.join("\0");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export type VectorArray = number[] | Float32Array;

export type memoryVector = {
  embedding: number[] | Float32Array;
  content: string;
  alreadySaved?: boolean;
};

export const chunkArray = <T>(arr: T[], chunkSize: number): T[][] => {
  if (chunkSize <= 0) return [arr.slice()];
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += chunkSize) {
    chunks.push(arr.slice(i, i + chunkSize));
  }

  return chunks;
};