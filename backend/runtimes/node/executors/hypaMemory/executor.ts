import { randomUUID } from "node:crypto";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  hypaActionReplySchema,
  type HypaAction,
  type HypaActionReply,
  type HypaAdvanceResult,
  type HypaExecutionContext,
  type HypaRunResult,
  type HypaSession,
  type HypaStartRequest,
} from "./types.ts";
import { parseStartRequest } from "./parsing.ts";
import { executorRouteGuards } from "../executorRouteGuards.ts";
import {
  clearQueryEmbeddingCache,
  getQueryEmbeddingCacheStats,
} from "./queryCache.ts";
import { runLegacy } from "./legacyFlow.ts";
import { runV2 } from "./v2Flow.ts";
import { runV3 } from "./v3Flow.ts";

/** Session TTL and capacity. 세션 TTL과 최대 개수. */
const SESSION_TTL_MS = 5 * 60 * 1000;
const MAX_SESSIONS = 32;

const sessions = new Map<string, HypaSession>();

/** Missing-session error carrying a stable code. 안정적인 코드를 가진 세션 부재 오류. */
class HypaSessionMissingError extends Error {
  readonly code = "hypa_session_missing";
}

/** Deletes expired sessions and evicts the oldest ones. 만료된 세션을 삭제하고 가장 오래된 세션을 제거하는 함수. */
function cleanSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.lastAccess > SESSION_TTL_MS) sessions.delete(id);
  }
  while (sessions.size >= MAX_SESSIONS) {
    let oldestId: string | undefined;
    let oldestAccess = Infinity;
    for (const [id, session] of sessions.entries()) {
      if (session.lastAccess < oldestAccess) {
        oldestAccess = session.lastAccess;
        oldestId = id;
      }
    }
    if (oldestId === undefined) break;
    sessions.delete(oldestId);
  }
}

/** Picks the execution generator for the request mode. 요청 모드에 맞는 실행 제너레이터를 고르는 함수. */
function createExecution(
  request: HypaStartRequest,
  context: HypaExecutionContext,
): AsyncGenerator<HypaAction, HypaRunResult, HypaActionReply | undefined> {
  if (request.mode === "legacy") return runLegacy(request, context);
  if (request.mode === "v2") return runV2(request, context);
  return runV3(request, context);
}

/** Advances a session by one step and reports the next action. 세션을 한 단계 진행시키고 다음 동작을 보고하는 함수. */
async function advanceSession(
  id: string,
  session: HypaSession,
  value: HypaActionReply | undefined,
  first = false,
): Promise<HypaAdvanceResult> {
  session.lastAccess = Date.now();
  const step = first
    ? await session.generator.next()
    : await session.generator.next(value);
  if (step.done) {
    sessions.delete(id);
    return { status: "done", result: step.value };
  }
  session.actionId = randomUUID();
  return {
    status: "action",
    sessionId: id,
    action: { id: session.actionId, ...step.value },
  };
}

/** Starts a memory session from an untrusted body. 신뢰할 수 없는 본문으로 메모리 세션을 시작하는 함수. */
async function start(
  rawRequest: unknown,
  context: HypaExecutionContext,
): Promise<HypaAdvanceResult> {
  cleanSessions();
  const request = parseStartRequest(rawRequest);
  const id = randomUUID();
  const session: HypaSession = {
    scope: context.scope,
    generator: createExecution(request, context),
    lastAccess: Date.now(),
    actionId: null,
  };
  sessions.set(id, session);
  try {
    return await advanceSession(id, session, undefined, true);
  } catch (error) {
    sessions.delete(id);
    throw error;
  }
}

/** Resumes a session with the client action result. 클라이언트 동작 결과로 세션을 이어가는 함수. */
async function resume(
  sessionId: string,
  actionId: string | undefined,
  value: HypaActionReply | undefined,
  context: HypaExecutionContext,
): Promise<HypaAdvanceResult> {
  const session = sessions.get(sessionId);
  if (!session || session.scope !== context.scope) {
    throw new HypaSessionMissingError("Hypa memory session not found");
  }
  if (!actionId || actionId !== session.actionId) {
    throw new TypeError("Hypa memory action id does not match");
  }
  session.actionId = null;
  try {
    return await advanceSession(sessionId, session, value, false);
  } catch (error) {
    sessions.delete(sessionId);
    throw error;
  }
}

/** Cancels a session when it belongs to the scope. 스코프에 속한 세션을 취소하는 함수. */
function cancel(sessionId: string, context: HypaExecutionContext): void {
  const session = sessions.get(sessionId);
  if (session && session.scope === context.scope) {
    sessions.delete(sessionId);
  }
}

/** Registers the hypa-memory routes with caller guards. 호출자 보호 미들웨어로 hypa-memory 라우트를 등록하는 함수. */
function registerRoutes(
  app: Hono,
  options: {
    auth?: MiddlewareHandler;
    limiter?: MiddlewareHandler;
    getScope: (request: Request) => Promise<string>;
  },
): void {
  const guards = executorRouteGuards(options.auth, options.limiter);
  const { getScope } = options;
  if (guards.length) app.use("/api/hypa-memory/start", ...guards);
  app.post("/api/hypa-memory/start", async (c) => {
    try {
      const body = await c.req.json().catch(() => undefined);
      return c.json(
        await start(body, { scope: await getScope(c.req.raw) }),
      );
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  });

  if (guards.length) {
    app.use("/api/hypa-memory/:sessionId/continue", ...guards);
  }
  app.post("/api/hypa-memory/:sessionId/continue", async (c) => {
    try {
      const body = await c.req.json().catch(() => undefined);
      const { actionId, value } = parseContinuationBody(body);
      return c.json(
        await resume(c.req.param("sessionId"), actionId, value, {
          scope: await getScope(c.req.raw),
        }),
      );
    } catch (error) {
      if (error instanceof HypaSessionMissingError) {
        return c.json({ error: error.message, code: error.code }, 404);
      }
      if (error instanceof TypeError || error instanceof RangeError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  });

  if (guards.length) app.use("/api/hypa-memory/:sessionId", ...guards);
  app.delete("/api/hypa-memory/:sessionId", async (c) => {
    cancel(c.req.param("sessionId"), {
      scope: await getScope(c.req.raw),
    });
    return c.body(null, 204);
  });
}

const continuationBodySchema = z.strictObject({
  actionId: z.string().min(1),
  value: hypaActionReplySchema.optional(),
});

/**
 * Parses the continue request body into action id and typed reply value.
 * 이어 요청 본문을 동작 id와 타입이 지정된 응답 값으로 파싱한다.
 */
function parseContinuationBody(body: unknown): {
  actionId: string | undefined;
  value: HypaActionReply | undefined;
} {
  const parsed = continuationBodySchema.safeParse(body);
  if (!parsed.success) return { actionId: undefined, value: undefined };
  return {
    actionId: parsed.data.actionId,
    value: parsed.data.value,
  };
}

/** Creates the Hypa memory executor. Hypa 메모리 실행기를 만드는 함수. */
export function createHypaMemoryExecutor() {
  return {
    start,
    resume,
    cancel,
    registerRoutes,
    getQueryCacheStats: getQueryEmbeddingCacheStats,
    clearQueryCache: clearQueryEmbeddingCache,
  };
}