import { z } from "zod";
import type {
  NodeVectorCacheClearResult,
  NodeVectorCacheStats,
} from "./remoteComputeClient";

export {
  hypaMemorySessionResponseSchema,
  type HypaMemorySessionResponse,
} from "@risuai/protocol/domain/hypaMemory.ts";
export {
  nodeProviderCapabilitiesSchema as providerCapabilitiesSchema,
  nodeProviderExecutionResultSchema as providerExecutionResultSchema,
  nodeProviderTransportResultSchema as providerTransportResultSchema,
} from "@risuai/protocol/providerExecution.ts";

export const chatContinuationDecisionSchema = z.strictObject({
  shouldContinue: z.boolean(),
  resultTokens: z.number(),
  reason: z
    .enum(["minimum-tokens", "incomplete"])
    .nullable(),
});

export const chatGenerationPlanSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    keptIndexes: z.array(z.number()),
    inputTokens: z.number(),
    outputTokens: z.number(),
    generationId: z.string(),
    generationModel: z.string(),
  }),
  z.strictObject({ ok: z.literal(false), requiredTokens: z.number() }),
]);

export const tokenizeCountResponseSchema = z.strictObject({
  counts: z.array(z.number()),
});

const loreMatchLogSchema = z.strictObject({
  prompt: z.string(),
  source: z.string(),
  activated: z.string(),
});

export const loreMatchBatchResponseSchema = z.strictObject({
  results: z.array(
    z.strictObject({ matched: z.boolean(), logs: z.array(loreMatchLogSchema) }),
  ),
});

export const loreResolveResponseSchema = z.strictObject({
  activatedIndexes: z.array(z.number()),
  logs: z.array(loreMatchLogSchema),
});

export const vectorIndexStatusResponseSchema = z.strictObject({
  ready: z.boolean(),
  missingIds: z.array(z.string()),
  size: z.number(),
});

export const vectorIndexSearchResponseSchema = z.strictObject({
  results: z.array(z.array(z.tuple([z.string(), z.number()]))),
});

export const vectorCacheStatsSchema: z.ZodType<NodeVectorCacheStats> = z.strictObject({
  vector: z.strictObject({
    memory: z.strictObject({
      indexes: z.number(),
      vectors: z.number(),
      bytes: z.number(),
    }),
    disk: z.strictObject({
      enabled: z.boolean(),
      indexes: z.number(),
      vectors: z.number(),
      bytes: z.number(),
      pendingWrites: z.number(),
    }),
    limits: z.strictObject({
      memoryBytes: z.number(),
      perIndexMemoryBytes: z.number(),
      diskBytes: z.number(),
      memoryIndexes: z.number(),
      vectorsPerIndex: z.number(),
    }),
  }),
  query: z.strictObject({
    entries: z.number(),
    bytes: z.number(),
    hits: z.number(),
    misses: z.number(),
    coalesced: z.number(),
    limits: z.strictObject({ entries: z.number(), bytes: z.number() }),
  }),
});

export const vectorCacheClearResultSchema: z.ZodType<NodeVectorCacheClearResult> =
  z.strictObject({
    vector: z.strictObject({
      memoryIndexes: z.number(),
      memoryVectors: z.number(),
      diskIndexes: z.number(),
      diskBytes: z.number(),
    }),
    query: z.strictObject({ entries: z.number(), bytes: z.number() }),
  });
