import { globalFetch } from "src/ts/core/globalApi.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

import { contextHash, type VectorArray } from "./hypamemory";
import {
  parseGroupedEmbeddings,
  parseQueryEmbeddings,
} from "./apiResponse";

export interface ContextualEmbeddingProvider {
  readonly modelId: string;
  embedDocumentGroups(groups: string[][]): Promise<VectorArray[][]>;
  embedQueries(queries: string[]): Promise<VectorArray[]>;
  getCacheKeySuffix(contextTexts?: string[]): string;
}

interface VoyageContextConfig {
  readonly key: string;
  readonly modelId: string;
  readonly label: string;
  readonly outputDimension?: number;
  readonly outputDtype?: string;
}

const VOYAGE_CONTEXT_CONFIGS: Readonly<Record<string, VoyageContextConfig>> = {
  voyageContext3: {
    key: "voyageContext3",
    modelId: "voyage-context-3",
    label: "Voyage Context 3",
  },
  voyageContext4: {
    key: "voyageContext4",
    modelId: "voyage-context-4",
    label: "Voyage Context 4",
    outputDimension: 2048,
    outputDtype: "float",
  },
};

/**
 * Checks whether a HypaModel identifier uses contextualized embeddings.
 * HypaModel 식별자가 컨텍스트 임베딩을 사용하는지 확인합니다.
 *
 * @param model - HypaModel identifier. HypaModel 식별자.
 * @returns `true` if the model is a contextual embedding model. 컨텍스트 임베딩 모델이면 `true`.
 */
export function isContextModel(model: string): boolean {
  return Object.hasOwn(VOYAGE_CONTEXT_CONFIGS, model);
}

/**
 * Returns the contextual embedding provider instance for the given model, or `null`.
 * 주어진 모델에 해당하는 컨텍스트 임베딩 프로바이더 인스턴스를 반환하거나 없으면 `null`을 반환합니다.
 *
 * @param model - HypaModel identifier. HypaModel 식별자.
 * @returns Contextual embedding provider or `null`. 컨텍스트 임베딩 프로바이더 또는 `null`.
 */
export function getContextProvider(
  model: string,
): ContextualEmbeddingProvider | null {
  if (!Object.hasOwn(VOYAGE_CONTEXT_CONFIGS, model)) return null;
  const config = VOYAGE_CONTEXT_CONFIGS[model];
  return config ? new VoyageContextProvider(config) : null;
}

const VOYAGE_API_URL = "https://api.voyageai.com/v1/contextualizedembeddings";
const MAX_CHUNKS_PER_REQUEST = 16000;
const MAX_INPUTS_PER_REQUEST = 1000;

class VoyageContextProvider implements ContextualEmbeddingProvider {
  readonly modelId: string;
  private readonly config: VoyageContextConfig;

  constructor(config: VoyageContextConfig) {
    this.config = config;
    this.modelId = config.modelId;
  }

  private async getApiKey(): Promise<string> {
    const sql = await getSqlStorage();
    const apiKey = (await sql.setting.get("voyageApiKey"))?.trim();
    if (!apiKey) {
      throw new Error(`${this.config.label} requires a Voyage API Key`);
    }

    return apiKey;
  }

  private buildRequestBody(
    inputs: string[][],
    inputType: "document" | "query",
  ) {
    return {
      model: this.config.modelId,
      inputs,
      input_type: inputType,
      ...(this.config.outputDimension !== undefined
        ? { output_dimension: this.config.outputDimension }
        : {}),
      ...(this.config.outputDtype !== undefined
        ? { output_dtype: this.config.outputDtype }
        : {}),
    };
  }

  async embedDocumentGroups(groups: string[][]): Promise<VectorArray[][]> {
    const apiKey = await this.getApiKey();
    const batches = this.batchGroups(groups);
    const allResults: VectorArray[][] = Array.from(
      { length: groups.length },
      () => [],
    );

    let groupOffset = 0;
    for (const batch of batches) {
      const response = await globalFetch(VOYAGE_API_URL, {
        headers: {
          Authorization: "Bearer " + apiKey,
          "Content-Type": "application/json",
        },
        body: this.buildRequestBody(batch, "document"),
      });

      if (!response.ok) {
        throw new Error(JSON.stringify(response.data));
      }

      const parsed = parseGroupedEmbeddings(response.data);
      if (!parsed || parsed.length !== batch.length) {
        throw new Error(JSON.stringify(response.data));
      }

      for (let i = 0; i < batch.length; i++) {
        allResults[groupOffset + i] = parsed[i];
      }

      groupOffset += batch.length;
    }

    return allResults;
  }

  async embedQueries(queries: string[]): Promise<VectorArray[]> {
    const apiKey = await this.getApiKey();
    const response = await globalFetch(VOYAGE_API_URL, {
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: this.buildRequestBody(
        queries.map((s) => [s]),
        "query",
      ),
    });

    if (!response.ok) {
      throw new Error(JSON.stringify(response.data));
    }

    const parsed = parseQueryEmbeddings(response.data);
    if (!parsed || parsed.length !== queries.length) {
      throw new Error(JSON.stringify(response.data));
    }

    return parsed;
  }

  getCacheKeySuffix(contextTexts?: string[]): string {
    const dimPart =
      this.config.outputDimension !== undefined
        ? `|dim:${this.config.outputDimension}`
        : "";
    const ctxPart =
      contextTexts && contextTexts.length > 1
        ? `|ctx:${contextHash(contextTexts)}`
        : "";
    return `|${this.config.key}${dimPart}${ctxPart}`;
  }

  private batchGroups(groups: string[][]): string[][][] {
    const batches: string[][][] = [];
    let currentBatch: string[][] = [];
    let currentChunkCount = 0;

    for (const group of groups) {
      if (
        currentBatch.length > 0 &&
        (currentBatch.length + 1 > MAX_INPUTS_PER_REQUEST ||
          currentChunkCount + group.length > MAX_CHUNKS_PER_REQUEST)
      ) {
        batches.push(currentBatch);
        currentBatch = [];
        currentChunkCount = 0;
      }
      currentBatch.push(group);
      currentChunkCount += group.length;
    }

    if (currentBatch.length > 0) batches.push(currentBatch);

    return batches;
  }
}
