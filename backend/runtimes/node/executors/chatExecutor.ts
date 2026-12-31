import { randomUUID } from "node:crypto";
import {
  createChatGenerationPlan,
  type ChatGenerationRuntime,
} from "../../../../shared/chat/generation.ts";
import type { OpenAIChat } from "../../../../shared/chat/types.ts";
import {
  decideAutoContinuation,
  endsWithCompletionPunctuation,
} from "../../../../shared/chat/finalization.ts";
import { countChatTokensDetailed } from "../../../../shared/chat/tokenAccounting.ts";
import {
  normalizeChatPlanRequest,
  normalizeChatContinuationRequest,
  type NodeChatContinuationDecision,
  type NodeChatContinuationRequestInput,
  type NodeChatGenerationPlan,
  type NodeChatPlanRequest,
  type NodeChatPlanRequestInput,
} from "../../../../shared/protocol/chatExecutor.ts";
import type { Hono, MiddlewareHandler } from "hono";
import { countTokensBatch as defaultCountTokensBatch } from "../util/tokenizeCount.ts";
import { executorRouteGuards } from "./executorRouteGuards.ts";

/** Injectable dependencies of the Node chat executor. Node 채팅 실행기의 주입 의존성. */
interface NodeChatExecutorOptions {
  countTokensBatch?: typeof defaultCountTokensBatch;
  createGenerationId?: () => string;
}

/** Route registration options. 라우트 등록 옵션. */
interface ChatRouteOptions {
  auth?: MiddlewareHandler;
  limiter?: MiddlewareHandler;
}

/** Handlers consumed by route registration. 라우트 등록이 사용하는 핸들러. */
interface ChatRouteHandlers {
  planGeneration(
    rawInput: NodeChatPlanRequestInput | undefined,
  ): Promise<NodeChatGenerationPlan>;
  planContinuation(
    rawInput: NodeChatContinuationRequestInput | undefined,
  ): Promise<NodeChatContinuationDecision>;
}

/** Invalid chat-plan request marker. 잘못된 채팅 계획 요청 식별자. */
class ChatPlanRequestError extends TypeError {}

/** Invalid chat-continuation request marker. 잘못된 채팅 이어쓰기 요청 식별자. */
class ChatContinuationRequestError extends TypeError {}

/**
 * Builds the planning runtime backed by the Node tokenizer.
 * Node 토크나이저 기반의 계획 런타임을 만드는 함수.
 *
 * @param options - Executor dependencies. 실행기 의존성.
 * @param input - Normalized plan request. 정규화된 계획 요청.
 * @returns The planning runtime. 계획 런타임.
 */
function createPlanRuntime(
  options: NodeChatExecutorOptions,
  input: NodeChatPlanRequest,
): ChatGenerationRuntime<unknown, never> {
  const countTokensBatch = options.countTokensBatch ?? defaultCountTokensBatch;
  const createGenerationId =
    options.createGenerationId ?? (() => randomUUID());
  return {
    tokenizeChatsDetailed: (chats: OpenAIChat[]) =>
      countChatTokensDetailed(
        chats,
        (texts: string[]) => countTokensBatch(texts, input.encoding),
        {
          chatAdditionalTokens: input.chatAdditionalTokens,
          useName: input.useName === true,
          countThoughts: input.countThoughts,
          supportsInlayImage: input.supportsInlayImage === true,
          visionQuality: input.visionQuality,
        },
      ),
    getGenerationSettings: () => ({
      maxResponseTokens: input.maxResponseTokens,
    }),
    createGenerationId,
    getGenerationModel: () => input.model ?? "",
    requestModel: () => {
      throw new Error(
        "Node chat planning runtime cannot execute model requests yet",
      );
    },
  };
}

/**
 * Plans a generation by trimming token counts to the context window.
 * 컨텍스트 창에 맞춰 토큰 수를 줄여 생성을 계획하는 함수.
 *
 * @param options - Executor dependencies. 실행기 의존성.
 * @param rawInput - Untrusted plan request. 신뢰할 수 없는 계획 요청.
 * @returns The kept plan, or the required-token shortfall. 유지된 계획 또는 부족 토큰.
 * @throws For invalid plan requests. / 잘못된 계획 요청 시.
 */
async function planGeneration(
  options: NodeChatExecutorOptions,
  rawInput: NodeChatPlanRequestInput | undefined,
): Promise<NodeChatGenerationPlan> {
  const normalized = normalizeChatPlanRequest(rawInput);
  if (normalized.error !== undefined) {
    throw new ChatPlanRequestError(normalized.error);
  }
  const input = normalized.value;
  const runtime = createPlanRuntime(options, input);
  const plan = await createChatGenerationPlan(runtime, {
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

/**
 * Decides whether a finished result should auto-continue.
 * 종료된 결과를 이어 써야 하는지 판단하는 함수.
 *
 * @param options - Executor dependencies. 실행기 의존성.
 * @param rawInput - Untrusted continuation request. 신뢰할 수 없는 이어쓰기 요청.
 * @returns The continuation decision. 이어쓰기 판단 결과.
 * @throws For invalid continuation requests. / 잘못된 이어쓰기 요청 시.
 */
async function planContinuation(
  options: NodeChatExecutorOptions,
  rawInput: NodeChatContinuationRequestInput | undefined,
): Promise<NodeChatContinuationDecision> {
  const normalized = normalizeChatContinuationRequest(rawInput);
  if (normalized.error !== undefined) {
    throw new ChatContinuationRequestError(normalized.error);
  }
  const input = normalized.value;
  const countTokensBatch = options.countTokensBatch ?? defaultCountTokensBatch;
  const [generatedTokens = 0] = await countTokensBatch(
    [input.result],
    input.encoding,
  );
  const resultTokens = generatedTokens + input.usedContinueTokens;
  return decideAutoContinuation({
    resultTokens,
    minimumTokens: input.minimumTokens,
    continueIncomplete: input.continueIncomplete,
    endsWithPunctuation: endsWithCompletionPunctuation(input.result),
  });
}

/**
 * Registers authenticated plan/continuation routes with caller-provided guards.
 * 전달받은 보호 미들웨어와 인증으로 계획·이어쓰기 라우트를 등록하는 함수.
 *
 * @param app - Hono application. Hono 앱.
 * @param options - Auth and limiter middlewares. 인증·제한 미들웨어.
 * @param handlers - Bound plan/continuation handlers. 바인딩된 계획·이어쓰기 핸들러.
 */
function registerChatRoutes(
  app: Hono,
  options: ChatRouteOptions,
  handlers: ChatRouteHandlers,
): void {
  const guards = executorRouteGuards(options.auth, options.limiter);
  if (guards.length) app.use("/api/chat-executor/plan", ...guards);
  app.post("/api/chat-executor/plan", async (c) => {
    try {
      const body = await c.req
        .json<NodeChatPlanRequestInput | undefined>()
        .catch(() => undefined);
      return c.json({ plan: await handlers.planGeneration(body) });
    } catch (error) {
      if (
        error instanceof ChatPlanRequestError ||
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
      const body = await c.req
        .json<NodeChatContinuationRequestInput | undefined>()
        .catch(() => undefined);
      return c.json({ decision: await handlers.planContinuation(body) });
    } catch (error) {
      if (
        error instanceof ChatContinuationRequestError ||
        error instanceof RangeError
      ) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  });
}

/**
 * Creates the Node chat planning executor.
 * Node 채팅 계획 실행기를 만드는 함수.
 *
 * @param options - Tokenizer and generation-id overrides. 토크나이저·생성 id 재정의.
 * @returns Planning, continuation and route registration surface. 계획·이어쓰기·라우트 등록 표면.
 */
export function createNodeChatExecutor(options: NodeChatExecutorOptions = {}) {
  const handlers: ChatRouteHandlers = {
    planGeneration: (rawInput) => planGeneration(options, rawInput),
    planContinuation: (rawInput) => planContinuation(options, rawInput),
  };
  return {
    planGeneration: handlers.planGeneration,
    planContinuation: handlers.planContinuation,
    registerRoutes: (
      app: Hono,
      routeOptions: ChatRouteOptions = {},
    ): void => registerChatRoutes(app, routeOptions, handlers),
  };
}