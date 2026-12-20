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
"use strict";

import type { JsonObject } from "./json.ts";
import { TOKENIZER_ENCODINGS } from "./compute.ts";

const VALID_ENCODINGS = new Set<string>(TOKENIZER_ENCODINGS);
const VALID_ROLES = new Set<string>([
  "system",
  "user",
  "assistant",
  "function",
]);

interface IntegerBounds {
  min?: number;
  max?: number;
}

type NormalizedInteger =
  | { value: number; error?: never }
  | { value?: never; error: string };

type NormalizedChatMessage =
  | { value: OpenAIChat; error?: never }
  | { value?: never; error: string };

type NormalizedChatPlanRequest =
  | { value: NodeChatPlanRequest; error?: never }
  | { value?: never; error: string };

type NormalizedChatContinuationRequest =
  | { value: NodeChatContinuationRequest; error?: never }
  | { value?: never; error: string };

function isTokenizerEncoding(value: string): value is TokenizerEncoding {
  return VALID_ENCODINGS.has(value);
}

function finiteInteger(
  value: unknown,
  name: string,
  { min = 0, max = Number.MAX_SAFE_INTEGER }: IntegerBounds = {},
): NormalizedInteger {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    return { error: `${name} must be an integer from ${min} to ${max}` };
  }

  return { value };
}

function normalizeChatMessage(message: unknown, index: number): NormalizedChatMessage {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return { error: `formated[${index}] must be an object` };
  }
  const body = message as JsonObject;
  const role = body.role;

  if (
    typeof role !== "string" ||
    !VALID_ROLES.has(role) ||
    typeof body.content !== "string"
  ) {
    return { error: `formated[${index}] has an invalid role or content` };
  }

  if (body.name != null && typeof body.name !== "string") {
    return { error: `formated[${index}].name must be a string` };
  }

  if (
    body.thoughts != null &&
    (!Array.isArray(body.thoughts) ||
      body.thoughts.some((value) => typeof value !== "string"))
  ) {
    return { error: `formated[${index}].thoughts must be an array of strings` };
  }

  if (body.multimodals != null && !Array.isArray(body.multimodals)) {
    return { error: `formated[${index}].multimodals must be an array` };
  }

  return { value: body as OpenAIChat };
}

function normalizeChatPlanRequest(
  input: unknown,
): NormalizedChatPlanRequest;
function normalizeChatPlanRequest(
  input?: unknown,
): NormalizedChatPlanRequest | NormalizedChatMessage | NormalizedInteger {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Request body must be an object" };
  }
  const body = input as JsonObject;
  if (!Array.isArray(body.formated)) {
    return { error: "formated must be an array" };
  }
  if (body.formated.length > 4096) {
    return { error: "formated may contain at most 4096 messages" };
  }

  const messages: OpenAIChat[] = [];
  for (let index = 0; index < body.formated.length; index++) {
    const normalized = normalizeChatMessage(body.formated[index], index);
    if ("error" in normalized) return normalized;
    messages.push(normalized.value);
  }

  const maxContext = finiteInteger(body.maxContextTokens, "maxContextTokens", {
    min: 1,
    max: 10_000_000,
  });
  if ("error" in maxContext) return maxContext;
  const maxResponse = finiteInteger(
    body.maxResponseTokens,
    "maxResponseTokens",
    { min: 0, max: 10_000_000 },
  );
  if ("error" in maxResponse) return maxResponse;
  const additional = finiteInteger(
    body.chatAdditionalTokens,
    "chatAdditionalTokens",
    { min: 0, max: 1024 },
  );
  if ("error" in additional) return additional;
  if (
    typeof body.encoding !== "string" ||
    !isTokenizerEncoding(body.encoding)
  ) {
    return { error: "encoding is not supported" };
  }

  return {
    value: {
      formated: messages,
      maxContextTokens: maxContext.value,
      maxResponseTokens: maxResponse.value,
      chatAdditionalTokens: additional.value,
      encoding: body.encoding,
      useName: body.useName === true,
      countThoughts: body.countThoughts === true,
      supportsInlayImage: body.supportsInlayImage === true,
      visionQuality:
        typeof body.visionQuality === "string" ? body.visionQuality : "high",
      model: typeof body.model === "string" ? body.model.slice(0, 512) : "",
    },
  };
}

function normalizeChatContinuationRequest(
  input: unknown,
): NormalizedChatContinuationRequest;
function normalizeChatContinuationRequest(
  input?: unknown,
): NormalizedChatContinuationRequest | NormalizedInteger {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Request body must be an object" };
  }
  const body = input as JsonObject;
  if (typeof body.result !== "string") {
    return { error: "result must be a string" };
  }
  if (
    typeof body.encoding !== "string" ||
    !isTokenizerEncoding(body.encoding)
  ) {
    return { error: "encoding is not supported" };
  }
  const used = finiteInteger(
    body.usedContinueTokens,
    "usedContinueTokens",
    {
      min: 0,
      max: 10_000_000,
    },
  );
  if ("error" in used) return used;
  const minimum = finiteInteger(body.minimumTokens, "minimumTokens", {
    min: 0,
    max: 10_000_000,
  });
  if ("error" in minimum) return minimum;
  return {
    value: {
      result: body.result,
      encoding: body.encoding,
      usedContinueTokens: used.value,
      minimumTokens: minimum.value,
      continueIncomplete: body.continueIncomplete === true,
    },
  };
}

export { normalizeChatPlanRequest, normalizeChatContinuationRequest };
