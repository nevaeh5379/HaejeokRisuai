import { z } from "zod";
import type {
  NodeVectorCacheClearResult,
  NodeVectorCacheStats,
} from "./remoteComputeClient";

/**
 * Mirrors the `ProviderRoute` union from `shared/chat/providerRouting.ts`;
 * that module does not export a runtime list, so the values are repeated
 * here for schema validation.
 *
 * (KO) `shared/chat/providerRouting.ts`의 `ProviderRoute` 유니언을 미러합니다.
 * 해당 모듈은 런타임 목록을 내보내지 않으므로 스키마 검증을 위해 값을
 * 여기에 반복 정의합니다.
 */
const providerRoutes = [
  "openai",
  "openai-responses",
  "openai-legacy",
  "anthropic",
  "google",
  "novelai",
  "novellist",
  "cohere",
  "ooba-legacy",
  "ooba",
  "plugin",
  "kobold",
  "ollama",
  "horde",
  "webllm",
  "echo",
] as const;

const chatResponseExtras = {
  noRetry: z.boolean().optional(),
  special: z
    .object({ emotion: z.string().optional() })
    .optional(),
  model: z.string().optional(),
};

export const providerCapabilitiesSchema = z.object({
  formats: z.array(z.number().int()),
  routes: z.array(z.enum(providerRoutes)),
  transportFormats: z.array(z.number().int()).optional(),
});

export const providerExecutionResultSchema = z.union([
  z.object({ handled: z.literal(false) }),
  z.object({
    handled: z.literal(true),
    response: z.union([
      z.object({ type: z.literal("success"), result: z.string(), ...chatResponseExtras }),
      z.object({
        type: z.literal("fail"),
        result: z.string(),
        failByServerError: z.boolean().optional(),
        ...chatResponseExtras,
      }),
    ]),
  }),
]);

export const providerTransportResultSchema = z.union([
  z.object({ handled: z.literal(false) }),
  z.object({
    handled: z.literal(true),
    response: z.object({
      ok: z.boolean(),
      status: z.number().int(),
      data: z.unknown(),
    }),
  }),
]);

export const chatContinuationDecisionSchema = z.object({
  shouldContinue: z.boolean(),
  resultTokens: z.number(),
  reason: z
    .enum(["minimum-tokens", "incomplete"])
    .nullable(),
});

export const chatGenerationPlanSchema = z.union([
  z.object({
    ok: z.literal(true),
    keptIndexes: z.array(z.number()),
    inputTokens: z.number(),
    outputTokens: z.number(),
    generationId: z.string(),
    generationModel: z.string(),
  }),
  z.object({ ok: z.literal(false), requiredTokens: z.number() }),
]);

export const tokenizeCountResponseSchema = z.object({
  counts: z.array(z.number()),
});

const loreMatchLogSchema = z.object({
  prompt: z.string(),
  source: z.string(),
  activated: z.string(),
});

export const loreMatchBatchResponseSchema = z.object({
  results: z.array(
    z.object({ matched: z.boolean(), logs: z.array(loreMatchLogSchema) }),
  ),
});

export const loreResolveResponseSchema = z.object({
  activatedIndexes: z.array(z.number()),
  logs: z.array(loreMatchLogSchema),
});

export const vectorIndexStatusResponseSchema = z.object({
  ready: z.boolean(),
  missingIds: z.array(z.string()),
  size: z.number(),
});

export const vectorIndexSearchResponseSchema = z.object({
  results: z.array(z.array(z.tuple([z.string(), z.number()]))),
});

export const vectorCacheStatsSchema: z.ZodType<NodeVectorCacheStats> = z.object({
  vector: z.object({
    memory: z.object({
      indexes: z.number(),
      vectors: z.number(),
      bytes: z.number(),
    }),
    disk: z.object({
      enabled: z.boolean(),
      indexes: z.number(),
      vectors: z.number(),
      bytes: z.number(),
      pendingWrites: z.number(),
    }),
    limits: z.object({
      memoryBytes: z.number(),
      perIndexMemoryBytes: z.number(),
      diskBytes: z.number(),
      memoryIndexes: z.number(),
      vectorsPerIndex: z.number(),
    }),
  }),
  query: z.object({
    entries: z.number(),
    bytes: z.number(),
    hits: z.number(),
    misses: z.number(),
    coalesced: z.number(),
    limits: z.object({ entries: z.number(), bytes: z.number() }),
  }),
});

export const vectorCacheClearResultSchema: z.ZodType<NodeVectorCacheClearResult> =
  z.object({
    vector: z.object({
      memoryIndexes: z.number(),
      memoryVectors: z.number(),
      diskIndexes: z.number(),
      diskBytes: z.number(),
    }),
    query: z.object({ entries: z.number(), bytes: z.number() }),
  });

