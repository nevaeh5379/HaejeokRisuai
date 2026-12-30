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
 * `shared/chat/providerRouting.ts`의 `ProviderRoute` 유니언을 미러링함.
 * 해당 모듈은 런타임 목록을 내보내지 않으므로 스키마 검증을 위해 값을
 * 여기에 반복 정의함.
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
    .strictObject({ emotion: z.string().optional() })
    .optional(),
  model: z.string().optional(),
};

export const providerCapabilitiesSchema = z.strictObject({
  formats: z.array(z.number().int()),
  routes: z.array(z.enum(providerRoutes)),
  transportFormats: z.array(z.number().int()).optional(),
});

export const providerExecutionResultSchema = z.union([
  z.strictObject({ handled: z.literal(false) }),
  z.strictObject({
    handled: z.literal(true),
    response: z.union([
      z.strictObject({ type: z.literal("success"), result: z.string(), ...chatResponseExtras }),
      z.strictObject({
        type: z.literal("fail"),
        result: z.string(),
        failByServerError: z.boolean().optional(),
        ...chatResponseExtras,
      }),
    ]),
  }),
]);

type TransportDataValue =
  | string
  | number
  | boolean
  | null
  | TransportDataValue[]
  | { [key: string]: TransportDataValue };

const transportDataValueSchema: z.ZodType<TransportDataValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(transportDataValueSchema),
    z.record(z.string(), transportDataValueSchema),
  ]),
);

export const providerTransportResultSchema = z.union([
  z.strictObject({ handled: z.literal(false) }),
  z.strictObject({
    handled: z.literal(true),
    response: z.strictObject({
      ok: z.boolean(),
      status: z.number().int(),
      data: transportDataValueSchema,
    }),
  }),
]);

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


const hypaRoleSchema = z.enum(["system", "user", "assistant", "function"]);

const hypaMultiModalSchema = z.strictObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().finite().optional(),
  width: z.number().finite().optional(),
});

const hypaTokenizerMessageSchema = z.strictObject({
  role: hypaRoleSchema,
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(hypaMultiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});

const hypaChatMessageSchema = hypaTokenizerMessageSchema.extend({
  memo: z.string(),
});

const hypaChatMLMessageSchema = z.strictObject({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
  thoughts: z.array(z.string()),
});

const hypaV2DataSchema = z.strictObject({
  lastMainChunkID: z.number(),
  chunks: z.array(
    z.strictObject({
      mainChunkID: z.number(),
      text: z.string(),
    }),
  ),
  mainChunks: z.array(
    z.strictObject({
      id: z.number(),
      text: z.string(),
      chatMemos: z.array(z.string().nullable()),
      lastChatMemo: z.string().nullable(),
    }),
  ),
});

const hypaV3DataSchema = z.strictObject({
  summaries: z.array(
    z.strictObject({
      text: z.string(),
      chatMemos: z.array(z.string().nullable()),
      isImportant: z.boolean(),
      categoryId: z.string().optional(),
      tags: z.array(z.string()).optional(),
    }),
  ),
  categories: z
    .array(z.strictObject({ id: z.string(), name: z.string() }))
    .optional(),
  lastSelectedSummaries: z.array(z.number()).optional(),
  metrics: z
    .strictObject({
      lastImportantSummaries: z.array(z.number()),
      lastRecentSummaries: z.array(z.number()),
      lastSimilarSummaries: z.array(z.number()),
      lastRandomSummaries: z.array(z.number()),
    })
    .optional(),
  modalSettings: z
    .strictObject({
      displayMode: z.enum(["All", "Range", "Recent"]),
      displayRangeFrom: z.number(),
      displayRangeTo: z.number(),
      displayRecentCount: z.number(),
      displayImportant: z.boolean(),
      displaySelected: z.boolean(),
    })
    .optional(),
});

const hypaRunResultSchema = z.strictObject({
  currentTokens: z.number(),
  chats: z.array(hypaChatMessageSchema),
  error: z.string().optional(),
  memory: z
    .union([z.string(), hypaV2DataSchema, hypaV3DataSchema])
    .optional(),
  lastId: z.string().optional(),
});

const hypaActionResponseSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id: z.string(),
    type: z.literal("tokenize"),
    messages: z.array(hypaTokenizerMessageSchema),
  }),
  z.strictObject({
    id: z.string(),
    type: z.literal("tokenize-texts"),
    texts: z.array(z.string()),
  }),
  z.strictObject({
    id: z.string(),
    type: z.literal("distilbart"),
    text: z.string(),
  }),
  z.strictObject({
    id: z.string(),
    type: z.literal("summarize"),
    messages: z.array(hypaChatMLMessageSchema),
    parseContents: z.boolean().optional(),
  }),
]);

/** Validated Hypa memory session response. 검증된 Hypa 메모리 세션 응답. */
export const hypaMemorySessionResponseSchema = z.union([
  z.strictObject({
    status: z.literal("done"),
    result: hypaRunResultSchema,
  }),
  z.strictObject({
    status: z.literal("action"),
    sessionId: z.string(),
    action: hypaActionResponseSchema,
  }),
]);

/** Inferenced Hypa memory session response type. 추론된 Hypa 메모리 세션 응답 타입. */
export type HypaMemorySessionResponse = z.infer<
  typeof hypaMemorySessionResponseSchema
>;
