import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getClientAddress } from "../../http/clientAddress.ts";
import type { AuthEvaluation, LegacyObject } from "../../serverTypes.ts";

/**
 * Dependencies for reverse, hub, and streaming proxy routes.
 * 리버스·허브·스트리밍 프록시 라우트의 의존성입니다.
 */
export interface ProxyRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Proxy authentication middleware. 프록시 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** Evaluates the optional hub server-auth credential. 선택적 허브 서버 인증
   * 자격 증명을 평가합니다. */
  authorizeRequest: (request: Request) => Promise<AuthEvaluation>;
  /** Handles one reverse proxy request. 하나의 리버스 프록시 요청을 처리합니다. */
  reverseProxy: (request: Request, clientIp: string) => Promise<Response>;
  /** Handles one hub proxy request. 하나의 허브 프록시 요청을 처리합니다. */
  hubProxy: (request: Request) => Promise<Response>;
  /** Validates one target URL. 하나의 대상 URL을 검증합니다. */
  sanitizeTargetUrl: (url: string) => string | null;
  /** Normalizes forwarded headers. 전달될 헤더를 정규화합니다. */
  normalizeForwardHeaders: (input: unknown) => Record<string, string>;
  /** Normalizes heartbeat seconds. 하트비트 초를 정규화합니다. */
  normalizeHeartbeatSec: (heartbeatSec: number) => number;
  /** Creates one stream job. 하나의 스트림 작업을 생성합니다. */
  createStreamJob: (input: {
    heartbeatSec: number;
    timeoutMs: unknown;
  }) => LegacyObject;
  /** Starts one stream job in the background. 하나의 스트림 작업을
   * 백그라운드에서 시작합니다. */
  runStreamJob: (job: LegacyObject, input: LegacyObject) => void;
  /** Aborts and removes one job. 하나의 작업을 중단하고 제거합니다. */
  abortStreamJob: (jobId: string) => void;
  /** Looks up one job. 하나의 작업을 조회합니다. */
  getStreamJob: (jobId: string) => LegacyObject | undefined;
  /** Count of active jobs. 활성 작업 수입니다. */
  getStreamJobCount: () => number;
  /** Maximum stream request body size in base64 bytes. base64 바이트 단위
   * 스트림 요청 본문 최대 크기입니다. */
  maxBodyBase64Bytes: number;
  /** Maximum active stream jobs. 최대 활성 스트림 작업 수입니다. */
  maxActiveJobs: number;
}

/**
 * Builds the reverse proxy, hub proxy, and stream-job routes.
 * 리버스 프록시·허브 프록시·스트림 작업 라우트를 만듭니다.
 *
 * @param deps - Middleware and proxy services. 미들웨어와 프록시
 *   서비스입니다.
 * @returns The route app to mount under `/`. `/` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createProxyRoutes(deps: ProxyRouteDependencies) {
  const app = new Hono();

  const proxyHandler = async (c: Context) =>
    deps.reverseProxy(c.req.raw, getClientAddress(c));
  const hubHandler = async (c: Context) => {
    if (c.req.header("authorization") === "X-Node-Server-Auth") {
      const auth = await deps.authorizeRequest(c.req.raw);
      if (!auth.ok) {
        return c.json({ error: auth.error }, auth.status as 400);
      }
    }
    return deps.hubProxy(c.req.raw);
  };

  app.get("/proxy", deps.limiter, deps.requireAuth, proxyHandler);
  app.get("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.get("/hub-proxy/*", deps.limiter, hubHandler);
  app.post("/proxy", deps.limiter, deps.requireAuth, proxyHandler);
  app.post("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.put("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.patch("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.delete("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.post("/hub-proxy/*", deps.limiter, hubHandler);

  app.post("/proxy-stream-jobs", deps.limiter, deps.requireAuth, async (c) => {
    const body = (await c.req.json().catch(() => undefined)) as
      LegacyObject | undefined;
    const rawUrl = typeof body?.url === "string" ? body.url : "";
    const url = deps.sanitizeTargetUrl(
      decodeURIComponent(encodeURIComponent(rawUrl)),
    );
    if (!url) {
      return c.json(
        {
          error:
            "Invalid target URL. Only local/private network http(s) endpoints are allowed.",
        },
        400,
      );
    }
    const method =
      typeof body?.method === "string" ? body.method.toUpperCase() : "POST";
    if (!["POST", "GET", "PUT", "DELETE", "PATCH"].includes(method)) {
      return c.json({ error: "Invalid method" }, 400);
    }
    const bodyBase64 =
      typeof body?.bodyBase64 === "string" ? body.bodyBase64 : "";
    if (bodyBase64.length > deps.maxBodyBase64Bytes) {
      return c.json({ error: "Request body too large" }, 413);
    }
    if (deps.getStreamJobCount() >= deps.maxActiveJobs) {
      return c.json(
        { error: "Too many active stream jobs. Retry shortly." },
        429,
      );
    }
    const job = deps.createStreamJob({
      heartbeatSec: deps.normalizeHeartbeatSec(Number(body?.heartbeatSec)),
      timeoutMs: body?.timeoutMs,
    });
    deps.runStreamJob(job, {
      targetUrl: url,
      headers: deps.normalizeForwardHeaders(body?.headers),
      method,
      bodyBase64,
      clientIp: getClientAddress(c),
    });
    return c.json({
      jobId: job.id,
      heartbeatSec: job.heartbeatSec,
    });
  });

  app.delete(
    "/proxy-stream-jobs/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const jobId = c.req.param("jobId");
      if (!deps.getStreamJob(jobId)) return c.json({ success: true });
      deps.abortStreamJob(jobId);
      return c.json({ success: true });
    },
  );

  return app;
}

export type ProxyRoutes = ReturnType<typeof createProxyRoutes>;
