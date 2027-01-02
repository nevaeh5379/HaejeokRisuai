import { z } from "zod";
import type {
  NodeChatContinuationDecision,
  NodeChatContinuationRequest,
  NodeChatGenerationPlan,
  NodeChatPlanRequest,
} from "@risuai/protocol/chatExecutor.ts";
import type {
  NodeProviderCapabilities,
  NodeProviderExecutionRequest,
  NodeProviderExecutionResult,
  NodeProviderTransportRequest,
  NodeProviderTransportResult,
} from "@risuai/protocol/providerExecution.ts";
import { parseNodeProviderTransportResultBody } from "@risuai/protocol/boundaries/providerExecution.ts";
import type {
  LoreMatchBatchRequest,
  LoreMatchBatchResponse,
  LoreResolveRequest,
  LoreResolveResponse,
  TokenizeCountRequest,
  TokenizerEncoding,
  VectorIndexDescriptor,
  VectorIndexEntry,
  VectorIndexSearchRequest,
  VectorIndexSearchResult,
  VectorIndexStatusRequest,
  VectorIndexStatusResponse,
  VectorIndexUpsertRequest,
  VectorSearchMetric,
} from "@risuai/protocol/compute.ts";
import type { NodeApiClient } from "./nodeApiClient";
import { parseSchema, readRequiredJsonBody } from "./jsonBody";
import {
  chatContinuationDecisionSchema,
  chatGenerationPlanSchema,
  hypaMemorySessionResponseSchema,
  loreMatchBatchResponseSchema,
  loreResolveResponseSchema,
  providerCapabilitiesSchema,
  providerExecutionResultSchema,
  providerTransportResultSchema,
  tokenizeCountResponseSchema,
  type HypaMemorySessionResponse,
  vectorCacheClearResultSchema,
  vectorCacheStatsSchema,
  vectorIndexSearchResponseSchema,
  vectorIndexStatusResponseSchema,
} from "./computeSchemas";

export type NodeVectorCacheStats = {
  vector: {
    memory: { indexes: number; vectors: number; bytes: number };
    disk: {
      enabled: boolean;
      indexes: number;
      vectors: number;
      bytes: number;
      pendingWrites: number;
    };
    limits: {
      memoryBytes: number;
      perIndexMemoryBytes: number;
      diskBytes: number;
      memoryIndexes: number;
      vectorsPerIndex: number;
    };
  };
  query: {
    entries: number;
    bytes: number;
    hits: number;
    misses: number;
    coalesced: number;
    limits: { entries: number; bytes: number };
  };
};

export type NodeVectorCacheClearResult = {
  vector: {
    memoryIndexes: number;
    memoryVectors: number;
    diskIndexes: number;
    diskBytes: number;
  };
  query: { entries: number; bytes: number };
};

/**
 * HTTP failure for the Hypa memory endpoints, carrying the response status.
 *
 * (KO) Hypa 메모리 엔드포인트의 HTTP 실패. 응답 상태 코드를 담고 있다.
 */
export class HypaMemoryHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "HypaMemoryHttpError";
  }
}

/**
 * Parses a JSON response body with a schema, throwing the given message on
 * invalid data.
 *
 * (KO) JSON 응답 본문을 스키마로 파싱하며, 잘못된 데이터면 주어진
 * 메시지를 던진다.
 */
async function readSchemaBody<T>(
  response: Response,
  schema: z.ZodType<T>,
  message: string,
): Promise<T> {
  return parseSchema(schema, await readRequiredJsonBody(response), message);
}

export class RemoteComputeClient {
  private nodeProviderCapabilities: NodeProviderCapabilities | null = null;

  constructor(
    private readonly apiClient: NodeApiClient,
    private readonly getAuth: () => Promise<string>,
  ) {}

  private async getCachedAuth(): Promise<string> {
    return await this.getAuth();
  }

  async getNodeProviderCapabilities(
    abortSignal?: AbortSignal | null,
  ): Promise<NodeProviderCapabilities> {
    if (this.nodeProviderCapabilities) return this.nodeProviderCapabilities;
    const auth = await this.getCachedAuth();
    const response = await this.apiClient.request(
      "/api/chat-executor/providers",
      {
        headers: { "risu-auth": auth },
        signal: abortSignal ?? undefined,
      },
    );
    if (!response.ok) {
      const message = await response.text();
      throw new Error(
        `Server provider capabilities failed (${response.status}): ${message}`,
      );
    }
    const data = await readSchemaBody(
      response,
      providerCapabilitiesSchema,
      "Server provider capabilities returned an invalid response",
    );

    this.nodeProviderCapabilities = {
      formats: data.formats,
      routes: data.routes,
      transportFormats: data.transportFormats ?? [],
    };
    return this.nodeProviderCapabilities;
  }

  async executeChatProvider(
    request: NodeProviderExecutionRequest,
    abortSignal?: AbortSignal | null,
  ): Promise<NodeProviderExecutionResult> {
    const auth = await this.getCachedAuth();
    const response = await this.apiClient.request(
      "/api/chat-executor/provider",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "risu-auth": auth,
        },
        body: JSON.stringify(request),
        signal: abortSignal ?? undefined,
      },
    );
    if (!response.ok) {
      const message = await response.text();
      throw new Error(
        `Server provider execution failed (${response.status}): ${message}`,
      );
    }

    return await readSchemaBody(
      response,
      providerExecutionResultSchema,
      "Server provider execution returned an invalid response",
    );
  }

  async executeChatProviderTransport(
    request: NodeProviderTransportRequest,
    abortSignal?: AbortSignal | null,
  ): Promise<NodeProviderTransportResult> {
    const auth = await this.getCachedAuth();
    const response = await this.apiClient.request(
      "/api/chat-executor/transport",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "risu-auth": auth,
        },
        body: JSON.stringify(request),
        signal: abortSignal ?? undefined,
      },
    );
    if (!response.ok) {
      const message = await response.text();
      throw new Error(
        `Server provider transport failed (${response.status}): ${message}`,
      );
    }

    return parseNodeProviderTransportResultBody(
      await readRequiredJsonBody(response),
      providerTransportResultSchema,
      "Server provider transport returned an invalid response",
    );
  }

  async planChatContinuation(
    request: NodeChatContinuationRequest,
  ): Promise<NodeChatContinuationDecision> {
    const auth = await this.getCachedAuth();
    const response = await this.apiClient.request(
      "/api/chat-executor/continuation",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "risu-auth": auth,
        },
        body: JSON.stringify(request),
      },
    );
    if (!response.ok) {
      const message = await response.text();
      throw new Error(
        `Server chat continuation planning failed (${response.status}): ${message}`,
      );
    }
    const data = await readSchemaBody(
      response,
      z.strictObject({ decision: chatContinuationDecisionSchema }),
      "Server chat continuation planning returned an invalid response",
    );

    return data.decision;
  }

  async planChatGeneration(
    request: NodeChatPlanRequest,
  ): Promise<NodeChatGenerationPlan> {
    const auth = await this.getCachedAuth();
    const response = await this.apiClient.request("/api/chat-executor/plan", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "risu-auth": auth,
      },
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      const message = await response.text();
      throw new Error(
        `Server chat planning failed (${response.status}): ${message}`,
      );
    }
    const data = await readSchemaBody(
      response,
      z.strictObject({ plan: chatGenerationPlanSchema }),
      "Server chat planning returned an invalid response",
    );

    return data.plan;
  }

  async tokenizeCountBatch(
    texts: string[],
    encoding: TokenizerEncoding,
  ): Promise<number[]> {
    if (texts.length === 0) return [];

    const counts: number[] = new Array<number>(texts.length);
    const auth = await this.getCachedAuth();
    let currentIdx = 0;
    for (let offset = 0; offset < texts.length; offset += 1024) {
      const response = await this.apiClient.request("/api/tokenize-count", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "risu-auth": auth,
        },
        body: JSON.stringify({
          encoding,
          texts: texts.slice(offset, offset + 1024),
        } satisfies TokenizeCountRequest),
      });
      if (!response.ok) {
        const message = await response.text();
        throw new Error(
          `Server tokenization failed (${response.status}): ${message}`,
        );
      }
      const data = await readSchemaBody(
        response,
        tokenizeCountResponseSchema,
        "Server tokenization returned an invalid response",
      );

      for (let i = 0; i < data.counts.length; i++) {
        counts[currentIdx++] = data.counts[i];
      }
    }
    return counts;
  }

  async loreMatchBatch(
    payload: LoreMatchBatchRequest,
  ): Promise<LoreMatchBatchResponse["results"]> {
    if (payload.requests.length === 0) return [];
    const response = await this.apiClient.request("/api/lore-match-batch", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "risu-auth": await this.getCachedAuth(),
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error(
        `Server lore matching failed (${response.status}): ${await response.text()}`,
      );
    }

    const data = await readSchemaBody(
      response,
      loreMatchBatchResponseSchema,
      "Server lore matching returned an invalid response",
    );

    return data.results;
  }

  async loreResolve(payload: LoreResolveRequest): Promise<LoreResolveResponse> {
    const response = await this.apiClient.request("/api/lore-resolve", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "risu-auth": await this.getCachedAuth(),
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error(
        `Server recursive lore resolution failed (${response.status}): ${await response.text()}`,
      );
    }

    return await readSchemaBody(
      response,
      loreResolveResponseSchema,
      "Server recursive lore resolution returned an invalid response",
    );
  }

  async vectorIndexStatus(
    indexId: string,
    descriptors?: VectorIndexDescriptor[],
    revision?: string,
  ): Promise<VectorIndexStatusResponse> {
    const response = await this.apiClient.request("/api/vector-index/status", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "risu-auth": await this.getCachedAuth(),
      },
      body: JSON.stringify({
        indexId,
        descriptors,
        revision,
      } satisfies VectorIndexStatusRequest),
    });
    if (!response.ok) {
      throw new Error(
        `Vector index status failed (${response.status}): ${await response.text()}`,
      );
    }

    return await readSchemaBody(
      response,
      vectorIndexStatusResponseSchema,
      "Vector index status returned an invalid response",
    );
  }

  async vectorIndexUpsert(
    indexId: string,
    entries: VectorIndexEntry[],
  ): Promise<void> {
    const auth = await this.getCachedAuth();
    for (let offset = 0; offset < entries.length; offset += 64) {
      const response = await this.apiClient.request(
        "/api/vector-index/upsert",
        {
          method: "POST",
          headers: { "content-type": "application/json", "risu-auth": auth },
          body: JSON.stringify({
            indexId,
            entries: entries.slice(offset, offset + 64),
          } satisfies VectorIndexUpsertRequest),
        },
      );
      if (!response.ok) {
        throw new Error(
          `Vector index upsert failed (${response.status}): ${await response.text()}`,
        );
      }
    }
  }

  async vectorIndexSearch(
    indexId: string,
    queries: number[][],
    metric: VectorSearchMetric = "cosine",
    topK?: number,
  ): Promise<VectorIndexSearchResult> {
    const response = await this.apiClient.request("/api/vector-index/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "risu-auth": await this.getCachedAuth(),
      },
      body: JSON.stringify({
        indexId,
        queries,
        metric,
        topK,
      } satisfies VectorIndexSearchRequest),
    });
    if (!response.ok) {
      throw new Error(
        `Vector index search failed (${response.status}): ${await response.text()}`,
      );
    }
    const data = await readSchemaBody(
      response,
      vectorIndexSearchResponseSchema,
      "Vector index search returned an invalid response",
    );
    return data.results;
  }

  async vectorCacheStats(): Promise<NodeVectorCacheStats> {
    const response = await this.apiClient.request("/api/vector-index/cache", {
      headers: { "risu-auth": await this.getCachedAuth() },
    });
    if (!response.ok) {
      throw new Error(
        `Vector cache stats failed (${response.status}): ${await response.text()}`,
      );
    }

    return await readSchemaBody(
      response,
      vectorCacheStatsSchema,
      "Vector cache stats returned an invalid response",
    );
  }

  async clearVectorCache(): Promise<NodeVectorCacheClearResult> {
    const response = await this.apiClient.request("/api/vector-index/cache", {
      method: "DELETE",
      headers: { "risu-auth": await this.getCachedAuth() },
    });
    if (!response.ok) {
      throw new Error(
        `Vector cache clear failed (${response.status}): ${await response.text()}`,
      );
    }

    return await readSchemaBody(
      response,
      vectorCacheClearResultSchema,
      "Vector cache clear returned an invalid response",
    );
  }

  async startHypaMemorySession(
    request: object,
  ): Promise<HypaMemorySessionResponse> {
    const response = await this.apiClient.request("/api/hypa-memory/start", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "risu-auth": await this.getCachedAuth(),
      },
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      const message = await response.text();
      throw new HypaMemoryHttpError(
        `Server Hypa memory start failed (${response.status}): ${message}`,
        response.status,
      );
    }
    return await readSchemaBody(
      response,
      hypaMemorySessionResponseSchema,
      "Server Hypa memory start returned an invalid response",
    );
  }

  async continueHypaMemorySession(
    sessionId: string,
    actionId: string,
    value: object | string | number | boolean | null | undefined,
  ): Promise<HypaMemorySessionResponse> {
    const response = await this.apiClient.request(
      `/api/hypa-memory/${encodeURIComponent(sessionId)}/continue`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "risu-auth": await this.getCachedAuth(),
        },
        body: JSON.stringify({ actionId, value }),
      },
    );
    if (!response.ok) {
      const message = await response.text();
      throw new HypaMemoryHttpError(
        `Server Hypa memory continuation failed (${response.status}): ${message}`,
        response.status,
      );
    }
    return await readSchemaBody(
      response,
      hypaMemorySessionResponseSchema,
      "Server Hypa memory continuation returned an invalid response",
    );
  }

  async cancelHypaMemorySession(sessionId: string): Promise<void> {
    try {
      await this.apiClient.request(
        `/api/hypa-memory/${encodeURIComponent(sessionId)}`,
        {
          method: "DELETE",
          headers: { "risu-auth": await this.getCachedAuth() },
        },
      );
    } catch {
      // Best-effort cleanup only. Server sessions also expire automatically.
    }
  }
}