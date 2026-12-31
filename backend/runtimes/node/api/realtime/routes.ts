import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { RealtimeGenerationState } from "../../../../../shared/protocol/src/realtimeEvents.ts";
import {
  readHonoJson,
  readHonoJsonOrUndefined,
} from "../../boundaries/httpJson.ts";
import {
  generationStateInputSchema,
  type GenerationStateInputValue,
} from "../../runtime/appOptionsSupport.ts";

const generationCancelBodySchema = z.strictObject({
  chatId: z.string(),
});

/**
 * Dependencies for the realtime control routes. Request bodies pass through
 * for downstream validation.
 * 실시간 제어 라우트의 의존성. 요청 본문은 하위 검증을 위해 그대로 전달한다.
 */
export interface RealtimeRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어. */
  requireAuth: MiddlewareHandler;
  /** Applies a generation state payload, or null when invalid. 생성 상태 페이로드를 적용한다 (유효하지 않으면 null). */
  updateGenerationState: (
    body: GenerationStateInputValue | null | undefined,
    clientId?: string,
  ) => RealtimeGenerationState | null;
  /** Cancels one generation. 생성 하나를 취소한다. */
  cancelGeneration: (
    chatId: string,
    clientId?: string,
  ) => RealtimeGenerationState | null;
  /** Running model jobs, or null. 실행 중인 모델 작업 목록 (없으면 null). */
  listRunningJobs: () => readonly { chatId: string; id: string }[] | null;
  /** Deletes one model job. 모델 작업 하나를 삭제한다. */
  deleteJob: (
    jobId: string,
  ) => Promise<
    | { success: true; aborted?: boolean; deleted?: boolean }
    | { error: string; httpStatus: number }
  >;
  /** Connects one SSE client to the event hub. SSE 클라이언트 하나를 이벤트 허브에 연결한다. */
  connectEvents: (request: Request) => Response;
}

/**
 * Builds the realtime control routes (generation state, cancellation, SSE).
 * 실시간 제어 라우트(생성 상태, 취소, SSE)를 생성한다.
 *
 * @param deps - Middleware and hub accessors. 미들웨어와 허브 접근기.
 * @returns Route app to mount under `/api`. `/api` 아래에 마운트할 라우트 앱.
 */
export function createRealtimeRoutes(deps: RealtimeRouteDependencies) {
  const app = new Hono();

  app.post(
    "/realtime/generation-state",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const body = await readHonoJsonOrUndefined(c, generationStateInputSchema);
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
      const parsed = await readHonoJson(c, generationCancelBodySchema);
      const chatId = parsed ? parsed.chatId.trim() : "";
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
