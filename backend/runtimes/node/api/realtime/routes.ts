import { Hono, type MiddlewareHandler } from "hono";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";

/**
 * Dependencies the realtime control routes reach through accessors. The
 * event hub and the model job manager stay on the server side; the bodies
 * are validated downstream, so they pass through untouched.
 * 실시간 제어 라우트가 접근기를 통해 도달하는 의존성입니다. 이벤트 허브와
 * 모델 작업 매니저는 서버 측에 남아 있으며, 본문은 하위에서 검증되므로
 * 건드리지 않고 통과합니다.
 */
export interface RealtimeRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** Applies one generation state payload, or null when invalid. 하나의
   * 생성 상태 페이로드를 적용하며, 올바르지 않으면 null입니다. */
  updateGenerationState: (body: unknown, clientId?: string) => unknown;
  /** Cancels one generation. 하나의 생성을 취소합니다. */
  cancelGeneration: (chatId: string, clientId?: string) => unknown;
  /** Running model jobs, or null. 실행 중인 모델 작업 또는 null입니다. */
  listRunningJobs: () => readonly { chatId: unknown; id: string }[] | null;
  /** Deletes one model job. 하나의 모델 작업을 삭제합니다. */
  deleteJob: (jobId: string) => Promise<unknown>;
  /** Connects one SSE client to the event hub. 하나의 SSE 클라이언트를
   * 이벤트 허브에 연결합니다. */
  connectEvents: (request: Request) => Response;
}

/**
 * Builds the realtime control routes (generation state, cancellation, and
 * the server-sent event stream).
 * 실시간 제어 라우트(생성 상태, 취소, 서버 전송 이벤트 스트림)를 만듭니다.
 *
 * @param deps - Middleware and hub accessors. 미들웨어와 허브 접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createRealtimeRoutes(deps: RealtimeRouteDependencies) {
  const app = new Hono();

  app.post(
    "/realtime/generation-state",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const body = await c.req.json<unknown>().catch(() => undefined);
      const state = deps.updateGenerationState(
        body,
        c.req.header("x-risu-client-id"),
      );
      if (!state) {
        return c.json({ error: "Invalid generation state payload" }, 400);
      }
      return c.json({ success: true });
    },
  );

  app.post(
    "/realtime/generation-cancel",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const body = parseJsonObject(
        await c.req.json<unknown>().catch(() => undefined),
      );
      const rawChatId = body ? objectProperty(body, "chatId") : undefined;
      const chatId = typeof rawChatId === "string" ? rawChatId.trim() : "";
      if (!chatId || chatId.length > 256) {
        return c.json({ error: "Invalid chat id" }, 400);
      }
      const clientId = c.req.header("x-risu-client-id");
      const cancelled = deps.cancelGeneration(chatId, clientId);
      const runningJobs = deps.listRunningJobs();
      const jobs = (runningJobs ?? []).filter((job) => job.chatId === chatId);
      await Promise.all(jobs.map((job) => deps.deleteJob(job.id)));
      return c.json({
        success: true,
        cancelled: Boolean(cancelled) || jobs.length > 0,
      });
    },
  );

  app.get("/realtime/events", deps.limiter, deps.requireAuth, (c) =>
    deps.connectEvents(c.req.raw),
  );

  return app;
}

export type RealtimeRoutes = ReturnType<typeof createRealtimeRoutes>;
