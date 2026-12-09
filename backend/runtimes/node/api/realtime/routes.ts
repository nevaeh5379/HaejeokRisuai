import { Hono, type MiddlewareHandler } from "hono";
import type { Request as BaseRequest, Response as NodeResponse } from "express";
import {
  respondHandled,
  type HonoBridgeBindings,
} from "../../http/honoBridge.ts";
import type { LegacyObject } from "../../serverTypes.ts";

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
  listRunningJobs: () => LegacyObject[] | null;
  /** Deletes one model job. 하나의 모델 작업을 삭제합니다. */
  deleteJob: (jobId: LegacyObject["id"]) => Promise<unknown>;
  /** Connects one SSE client to the event hub. The hub writes the stream
   * to the Node response until the client disconnects. 하나의 SSE 클라이언트를
   * 이벤트 허브에 연결합니다. 허브는 클라이언트가 연결을 끊을 때까지 스트림을
   * 원본 Node 응답에 씁니다. */
  connectEvents: (req: BaseRequest, res: NodeResponse) => void;
}

/**
 * Builds the realtime control routes (generation state and cancellation).
 * The server-sent event stream stays on the express side until its group
 * migrates.
 * 실시간 제어 라우트(생성 상태와 취소)를 만듭니다. 서버 전송 이벤트 스트림은
 * 해당 그룹이 마이그레이션될 때까지 express 측에 남습니다.
 *
 * @param deps - Middleware and hub accessors. 미들웨어와 허브 접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createRealtimeRoutes(deps: RealtimeRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  app.post(
    "/realtime/generation-state",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const body = (await c.req
        .json()
        .catch(() => undefined)) as LegacyObject | undefined;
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
      const body = (await c.req
        .json()
        .catch(() => undefined)) as LegacyObject | undefined;
      const chatId =
        typeof body?.chatId === "string" ? body.chatId.trim() : "";
      if (!chatId || chatId.length > 256) {
        return c.json({ error: "Invalid chat id" }, 400);
      }
      const clientId = c.req.header("x-risu-client-id");
      const cancelled = deps.cancelGeneration(chatId, clientId);
      const runningJobs = deps.listRunningJobs();
      const jobs = (runningJobs ?? []).filter(
        (job: LegacyObject) => job.chatId === chatId,
      );
      await Promise.all(
        jobs.map((job: LegacyObject) => deps.deleteJob(job.id)),
      );
      return c.json({
        success: true,
        cancelled: Boolean(cancelled) || jobs.length > 0,
      });
    },
  );

  app.get("/realtime/events", deps.limiter, deps.requireAuth, (c) => {
    deps.connectEvents(c.env.nodeRequest, c.env.nodeResponse);
    // The hub keeps the Node response open for the event stream; the
    // bridge skips sending the placeholder.
    // 허브는 이벤트 스트림을 위해 원본 Node 응답을 열어둔다; 브리지는
    // 자리표시자를 보내는 것을 건너뛴다.
    return respondHandled(c);
  });

  return app;
}

export type RealtimeRoutes = ReturnType<typeof createRealtimeRoutes>;