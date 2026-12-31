import { z } from "zod";

import type { OpenAIChat } from "../chat/types.ts";

import type { TokenizerEncoding } from "./compute.ts";

export interface NodeChatPlanRequest {
  formated: OpenAIChat[];
  maxContextTokens: number;
  maxResponseTokens: number;
  chatAdditionalTokens: number;
  encoding: TokenizerEncoding;
  useName?: boolean;
  countThoughts?: boolean;
  supportsInlayImage?: boolean;
  visionQuality?: string;
  model?: string;
}

export type NodeChatGenerationPlan =
  | {
      ok: true;
      keptIndexes: number[];
      inputTokens: number;
      outputTokens: number;
      generationId: string;
      generationModel: string;
    }
  | { ok: false; requiredTokens: number };

export interface NodeChatContinuationRequest {
  result: string;
  encoding: TokenizerEncoding;
  usedContinueTokens: number;
  minimumTokens: number;
  continueIncomplete: boolean;
}

export interface NodeChatContinuationDecision {
  shouldContinue: boolean;
  resultTokens: number;
  reason: "minimum-tokens" | "incomplete" | null;
}

const TOKENIZER_ENCODINGS = ["cl100k_base", "o200k_base"] as const;
const VALID_ROLES = [
  "system",
  "user",
  "assistant",
  "function",
] as const;

const roleSchema = z.enum(VALID_ROLES);
const multiModalSchema = z.strictObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});
const messageSchema = z.strictObject({
  role: roleSchema,
  content: z.string(),
  memo: z.string().optional(),
  name: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z
    .array(multiModalSchema)
    .nullish()
    .transform((value) => value ?? undefined),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});
const messageArraySchema = z
  .array(messageSchema)
  .max(4096, "formated may contain at most 4096 messages");
const integer = (min: number, max: number) =>
  z.number().int().min(min).max(max);
const encodingSchema = z.enum(TOKENIZER_ENCODINGS);
const planSchema = z.strictObject({
  formated: messageArraySchema,
  maxContextTokens: integer(1, 10_000_000),
  maxResponseTokens: integer(0, 10_000_000),
  chatAdditionalTokens: integer(0, 1024),
  encoding: encodingSchema,
  useName: z.literal(true).optional(),
  countThoughts: z.literal(true).optional(),
  supportsInlayImage: z.literal(true).optional(),
  visionQuality: z.string().optional(),
  model: z
    .string()
    .transform((value) => value.slice(0, 512))
    .optional(),
});
const continuationSchema = z.strictObject({
  result: z.string(),
  encoding: encodingSchema,
  usedContinueTokens: integer(0, 10_000_000),
  minimumTokens: integer(0, 10_000_000),
  continueIncomplete: z.literal(true).optional(),
});

export type NodeChatPlanRequestInput = z.input<typeof planSchema>;
export type NodeChatContinuationRequestInput = z.input<
  typeof continuationSchema
>;

type NormalizedChatPlanRequest =
  | { value: NodeChatPlanRequest; error?: never }
  | { value?: never; error: string };

type NormalizedChatContinuationRequest =
  | { value: NodeChatContinuationRequest; error?: never }
  | { value?: never; error: string };

/**
 * Validates and normalizes a Node chat generation planning request.
 * Node 채팅 생성 계획 요청을 검증하고 정규화한다.
 *
 * @param input - Raw chat planning request. 원시 채팅 계획 요청.
 * @returns Normalized plan request or a validation error. 정규화된 계획 요청 또는 검증 오류.
 */
function normalizeChatPlanRequest(
  input: NodeChatPlanRequestInput | undefined,
): NormalizedChatPlanRequest {
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message };
  }
  const value = parsed.data;
  return {
    value: {
      formated: value.formated,
      maxContextTokens: value.maxContextTokens,
      maxResponseTokens: value.maxResponseTokens,
      chatAdditionalTokens: value.chatAdditionalTokens,
      encoding: value.encoding,
      useName: value.useName === true,
      countThoughts: value.countThoughts === true,
      supportsInlayImage: value.supportsInlayImage === true,
      visionQuality: value.visionQuality ?? "high",
      model: value.model ?? "",
    },
  };
}

/**
 * Validates and normalizes a Node chat continuation request.
 * Node 채팅 이어쓰기 요청을 검증하고 정규화한다.
 *
 * @param input - Raw continuation request. 원시 이어쓰기 요청.
 * @returns Normalized continuation request or a validation error. 정규화된 이어쓰기 요청 또는 검증 오류.
 */
function normalizeChatContinuationRequest(
  input: NodeChatContinuationRequestInput | undefined,
): NormalizedChatContinuationRequest {
  const parsed = continuationSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message };
  }
  const value = parsed.data;
  return {
    value: {
      result: value.result,
      encoding: value.encoding,
      usedContinueTokens: value.usedContinueTokens,
      minimumTokens: value.minimumTokens,
      continueIncomplete: value.continueIncomplete === true,
    },
  };
}

export { normalizeChatPlanRequest, normalizeChatContinuationRequest };
