import { z } from "zod";
import {
  TOKENIZER_ENCODINGS,
  VECTOR_SEARCH_METRICS,
} from "../../../../../shared/protocol/compute.ts";

const loreMessageSchema = z.strictObject({
  role: z.string(),
  data: z.string(),
  displayName: z.string().optional(),
});

const loreMatchRequestSchema = z.strictObject({
  keys: z.array(z.string()),
  searchDepth: z.number(),
  regex: z.boolean(),
  fullWordMatching: z.boolean(),
  all: z.boolean().optional(),
  dontSearchWhenRecursive: z.boolean().optional(),
});

const loreResolveQuerySchema = z.strictObject({
  keys: z.array(z.string()),
  negative: z.boolean(),
  all: z.boolean().optional(),
});

const loreResolveInjectionSchema = z.strictObject({
  operation: z.enum(["append", "prepend", "replace"]),
  location: z.string(),
  param: z.string(),
  lore: z.boolean(),
});

const loreResolveEntrySchema = z.strictObject({
  index: z.number(),
  activated: z.boolean(),
  alwaysActive: z.boolean(),
  forceState: z.enum(["none", "activate", "deactivate"]),
  recursive: z.boolean(),
  content: z.string(),
  source: z.string(),
  regex: z.boolean(),
  scanDepth: z.number(),
  fullWordMatching: z.boolean(),
  dontSearchWhenRecursive: z.boolean(),
  searchQueries: z.array(loreResolveQuerySchema),
  depth: z.number(),
  pos: z.string(),
  role: z.enum(["system", "user", "assistant"]),
  order: z.number(),
  priority: z.number(),
  inject: loreResolveInjectionSchema.nullable(),
});

const vectorIndexDescriptorSchema = z.strictObject({
  id: z.string(),
  signature: z.string(),
});

const vectorIndexEntrySchema = z.strictObject({
  id: z.string(),
  signature: z.string(),
  embedding: z.array(z.number()),
});

/**
 * Body of `POST /api/tokenize-count`: texts to count and encoding name.
 * `POST /api/tokenize-count` 본문: 개수를 셀 텍스트 목록과 인코딩 이름.
 */
export const tokenizeCountRequestSchema = z.strictObject({
  texts: z.array(z.string()),
  encoding: z.enum(TOKENIZER_ENCODINGS),
});

/**
 * Body of `POST /api/lore-match-batch`: chat messages and lore scan requests.
 * `POST /api/lore-match-batch` 본문: 채팅 메시지와 로어 스캔 요청 목록.
 */
export const loreMatchBatchRequestSchema = z.strictObject({
  messages: z.array(loreMessageSchema),
  requests: z.array(loreMatchRequestSchema),
  username: z.string(),
  charName: z.string(),
});

/**
 * Body of `POST /api/lore-resolve`: chat messages and lore entries.
 * `POST /api/lore-resolve` 본문: 채팅 메시지와 로어 항목.
 */
export const loreResolveRequestSchema = z.strictObject({
  messages: z.array(loreMessageSchema),
  entries: z.array(loreResolveEntrySchema),
  username: z.string(),
  charName: z.string(),
});

/**
 * Body of `POST /api/vector-index/status`.
 * `POST /api/vector-index/status` 본문.
 */
export const vectorIndexStatusRequestSchema = z.strictObject({
  indexId: z.string(),
  revision: z.string().optional(),
  descriptors: z.array(vectorIndexDescriptorSchema).optional(),
});

/**
 * Body of `POST /api/vector-index/upsert`.
 * `POST /api/vector-index/upsert` 본문.
 */
export const vectorIndexUpsertRequestSchema = z.strictObject({
  indexId: z.string(),
  entries: z.array(vectorIndexEntrySchema),
});

/**
 * Body of `POST /api/vector-index/search`.
 * `POST /api/vector-index/search` 본문.
 */
export const vectorIndexSearchRequestSchema = z.strictObject({
  indexId: z.string(),
  queries: z.array(z.array(z.number())),
  metric: z.enum(VECTOR_SEARCH_METRICS).optional(),
  topK: z.number().int().positive().optional(),
});
