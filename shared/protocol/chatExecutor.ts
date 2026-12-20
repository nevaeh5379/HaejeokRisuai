import * as v from "valibot";

import type { OpenAIChat } from "../chat/types.ts";
import { objectProperty } from "./objectProperty.ts";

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

const roleSchema = v.picklist(VALID_ROLES);
function validOptionalName(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}
function validOptionalThoughts(value: unknown): boolean {
  if (value === undefined) return true;
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}
function validOptionalMultimodals(value: unknown): boolean {
  return value === undefined || value === null || Array.isArray(value);
}
const messageSchema = v.custom<OpenAIChat>((value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  if (
    !v.safeParse(roleSchema, objectProperty(value, "role")).success ||
    typeof objectProperty(value, "content") !== "string"
  ) {
    return false;
  }
  return (
    validOptionalName(objectProperty(value, "name")) &&
    validOptionalThoughts(objectProperty(value, "thoughts")) &&
    validOptionalMultimodals(objectProperty(value, "multimodals"))
  );
});
const messageArraySchema = v.pipe(
  v.array(messageSchema),
  v.maxLength(4096, "formated may contain at most 4096 messages"),
);
const integer = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const encodingSchema = v.picklist(TOKENIZER_ENCODINGS);
const planSchema = v.object({
  formated: messageArraySchema,
  maxContextTokens: integer(1, 10_000_000),
  maxResponseTokens: integer(0, 10_000_000),
  chatAdditionalTokens: integer(0, 1024),
  encoding: encodingSchema,
  useName: v.optional(v.literal(true)),
  countThoughts: v.optional(v.literal(true)),
  supportsInlayImage: v.optional(v.literal(true)),
  visionQuality: v.optional(v.string()),
  model: v.optional(v.pipe(v.string(), v.transform((value) => value.slice(0, 512)))),
});
const continuationSchema = v.object({
  result: v.string(),
  encoding: encodingSchema,
  usedContinueTokens: integer(0, 10_000_000),
  minimumTokens: integer(0, 10_000_000),
  continueIncomplete: v.optional(v.literal(true)),
});

type NormalizedChatPlanRequest =
  | { value: NodeChatPlanRequest; error?: never }
  | { value?: never; error: string };

type NormalizedChatContinuationRequest =
  | { value: NodeChatContinuationRequest; error?: never }
  | { value?: never; error: string };

function normalizeChatPlanRequest(
  input: unknown,
): NormalizedChatPlanRequest;
function normalizeChatPlanRequest(
  input?: unknown,
): NormalizedChatPlanRequest {
  const parsed = v.safeParse(planSchema, input);
  if (!parsed.success) {
    return { error: parsed.issues[0].message };
  }
  const value = parsed.output;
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

function normalizeChatContinuationRequest(
  input: unknown,
): NormalizedChatContinuationRequest;
function normalizeChatContinuationRequest(
  input?: unknown,
): NormalizedChatContinuationRequest {
  const parsed = v.safeParse(continuationSchema, input);
  if (!parsed.success) {
    return { error: parsed.issues[0].message };
  }
  const value = parsed.output;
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