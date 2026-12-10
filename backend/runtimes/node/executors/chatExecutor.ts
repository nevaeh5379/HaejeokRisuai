"use strict";

import * as crypto from "node:crypto";
import { createChatGenerationPlan } from "../../../../shared/chat/generation.ts";
import {
  decideAutoContinuation,
  endsWithCompletionPunctuation,
} from "../../../../shared/chat/finalization.ts";
import { countChatTokensDetailed } from "../../../../shared/chat/tokenAccounting.ts";
import {
  normalizeChatPlanRequest,
  normalizeChatContinuationRequest,
} from "../../../../shared/protocol/chatExecutor.ts";
import type { Hono, MiddlewareHandler } from "hono";
import { countTokensBatch as defaultCountTokensBatch } from "../util/tokenizeCount.ts";

function createNodeChatExecutor({
  countTokensBatch = defaultCountTokensBatch,
  createGenerationId = () => crypto.randomUUID(),
}: any = {}): any {
  async function planGeneration(rawInput?: any): Promise<any> {
    const normalized: any = normalizeChatPlanRequest(rawInput);
    if (normalized.error) {
      const error: any = new TypeError(normalized.error);
      error.code = "invalid_chat_plan";
      throw error;
    }
    const input: any = normalized.value;
    const runtime: any = {
      tokenizeChatsDetailed: (chats?: any) =>
        countChatTokensDetailed(
          chats,
          async (texts?: any) => countTokensBatch(texts, input.encoding),
          {
            chatAdditionalTokens: input.chatAdditionalTokens,
            useName: input.useName,
            countThoughts: input.countThoughts,
            supportsInlayImage: input.supportsInlayImage,
            visionQuality: input.visionQuality,
          },
        ),
      getGenerationSettings: () => ({
        maxResponseTokens: input.maxResponseTokens,
      }),
      createGenerationId,
      getGenerationModel: () => input.model,
      requestModel: async () => {
        throw new Error(
          "Node chat planning runtime cannot execute model requests yet",
        );
      },
    };
    const plan: any = await createChatGenerationPlan(runtime, {
      formated: input.formated,
      maxContextTokens: input.maxContextTokens,
    });
    if (!plan.ok) return plan;
    return {
      ok: true,
      keptIndexes: plan.keptIndexes,
      inputTokens: plan.inputTokens,
      outputTokens: plan.outputTokens,
      generationId: plan.generationId,
      generationModel: plan.generationModel,
    };
  }

  async function planContinuation(rawInput?: any): Promise<any> {
    const normalized: any = normalizeChatContinuationRequest(rawInput);
    if (normalized.error) {
      const error: any = new TypeError(normalized.error);
      error.code = "invalid_chat_continuation";
      throw error;
    }
    const input: any = normalized.value;
    const [generatedTokens] = await countTokensBatch(
      [input.result],
      input.encoding,
    );
    const resultTokens: any = generatedTokens + input.usedContinueTokens;
    return decideAutoContinuation({
      resultTokens,
      minimumTokens: input.minimumTokens,
      continueIncomplete: input.continueIncomplete,
      endsWithPunctuation: endsWithCompletionPunctuation(input.result),
    });
  }

  function registerRoutes(
    app: Hono,
    {
      auth,
      limiter,
    }: { auth?: MiddlewareHandler; limiter?: MiddlewareHandler } = {},
  ): void {
    const guards = [limiter, auth].filter(Boolean) as MiddlewareHandler[];
    if (guards.length) app.use("/api/chat-executor/plan", ...guards);
    app.post("/api/chat-executor/plan", async (c) => {
      try {
        const body = await c.req.json().catch(() => undefined);
        return c.json({ plan: await planGeneration(body) });
      } catch (error: any) {
        if (
          error?.code === "invalid_chat_plan" ||
          error instanceof RangeError
        ) {
          return c.json({ error: error.message }, 400);
        }
        throw error;
      }
    });

    if (guards.length) app.use("/api/chat-executor/continuation", ...guards);
    app.post("/api/chat-executor/continuation", async (c) => {
      try {
        const body = await c.req.json().catch(() => undefined);
        return c.json({ decision: await planContinuation(body) });
      } catch (error: any) {
        if (
          error?.code === "invalid_chat_continuation" ||
          error instanceof RangeError
        ) {
          return c.json({ error: error.message }, 400);
        }
        throw error;
      }
    });
  }

  return { planGeneration, planContinuation, registerRoutes };
}

export { createNodeChatExecutor };
