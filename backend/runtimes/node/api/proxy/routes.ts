import { Hono, type Context, type MiddlewareHandler } from "hono";
import type {
  Request as BaseRequest,
  Response as NodeResponse,
  NextFunction,
} from "express";
import { respondHandled } from "../../http/honoBridge.ts";
import type { HonoBridgeBindings } from "../../http/honoBridge.ts";
import type { LegacyObject } from "../../serverTypes.ts";

/**
 * Dependencies the proxy routes reach through accessors. The reverse-proxy
 * and hub-proxy handlers, the auth check, and the stream-job machinery all
 * stay on the server side; the module registers the routes and delegates.
 * 프록시 라우트가 접근기를 통해 도달하는 의존성입니다. 리버스 프록시와 허브
 * 프록시 핸들러, 인증 검사, 스트림 작업 메커니즘은 모두 서버 측에 남고,
 * 모듈은 라우트를 등록하고 위임합니다.
 */
export interface ProxyRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Proxy authentication check writing its own failure response. 자체
   * 실패 응답을 쓰는 프록시 인증 검사입니다. */
  checkProxyAuth: (req: BaseRequest, res: NodeResponse) => Promise<boolean>;
  /** GET reverse proxy handler. GET 리버스 프록시 핸들러입니다. */
  reverseProxyGet: (
    req: BaseRequest,
    res: NodeResponse,
    next: NextFunction,
  ) => Promise<void>;
  /** Body-carrying reverse proxy handler. 본문을 담은 리버스 프록시
   * 핸들러입니다. */
  reverseProxy: (
    req: BaseRequest,
    res: NodeResponse,
    next: NextFunction,
  ) => Promise<void>;
  /** Hub proxy handler. 허브 프록시 핸들러입니다. */
  hubProxy: (req: BaseRequest, res: NodeResponse) => Promise<void>;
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
  /** Starts one stream job in the background. 하나의 스트림 작업을 백그라운드에서 시작합니다. */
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
 * Builds the proxy routes (reverse proxy, hub proxy, and stream jobs). The
 * streaming handlers write straight to the bridged Node response, so every
 * route hands the placeholder back to the bridge after delegation.
 * 프록시 라우트(리버스 프록시, 허브 프록시, 스트림 작업)를 만듭니다.
 * 스트리밍 핸들러는 브리지된 원본 Node 응답에 직접 쓰므로, 모든 라우트는
 * 위임 후 자리표시자를 브리지에 돌려줍니다.
 *
 * @param deps - Middleware and handler accessors. 미들웨어와 핸들러
 *   접근기입니다.
 * @returns The route app to mount under `/`. `/` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createProxyRoutes(deps: ProxyRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  const proxyGetHandler = async (c: Context) => {
    await deps.reverseProxyGet(
      c.env.nodeRequest,
      c.env.nodeResponse,
      c.env.next,
    );
    return respondHandled(c);
  };

  const proxyBodyHandler = async (c: Context) => {
    await deps.reverseProxy(
      c.env.nodeRequest,
      c.env.nodeResponse,
      c.env.next,
    );
    return respondHandled(c);
  };

  const hubProxyHandler = async (c: Context) => {
    await deps.hubProxy(c.env.nodeRequest, c.env.nodeResponse);
    return respondHandled(c);
  };

  app.get("/proxy", deps.limiter, proxyGetHandler);
  app.get("/proxy2", deps.limiter, proxyGetHandler);
  app.get("/hub-proxy/*", deps.limiter, hubProxyHandler);

  app.post("/proxy", deps.limiter, proxyBodyHandler);
  app.post("/proxy2", deps.limiter, proxyBodyHandler);
  app.put("/proxy2", deps.limiter, proxyBodyHandler);
  app.patch("/proxy2", deps.limiter, proxyBodyHandler);
  app.delete("/proxy2", deps.limiter, proxyBodyHandler);
  app.post("/hub-proxy/*", deps.limiter, hubProxyHandler);

  app.post(
    "/proxy-stream-jobs",
    deps.limiter,
    async (c) => {
      const nodeReq = c.env.nodeRequest;
      const nodeRes = c.env.nodeResponse;
      if (!(await deps.checkProxyAuth(nodeReq, nodeRes))) {
        // The auth check wrote the failure response itself.
        // 인증 검사가 실패 응답을 자신이 기록했다.
        return respondHandled(c);
      }

      const body = (await c.req
        .json()
        .catch(() => undefined)) as LegacyObject | undefined;
      const rawUrl = typeof body?.url === "string" ? body.url : "";
      const encodedUrl = encodeURIComponent(rawUrl);
      const url = deps.sanitizeTargetUrl(decodeURIComponent(encodedUrl));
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
        typeof body?.method === "string"
          ? body.method.toUpperCase()
          : "POST";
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
      const headers = deps.normalizeForwardHeaders(body?.headers);
      const heartbeatSec = deps.normalizeHeartbeatSec(
        Number(body?.heartbeatSec),
      );
      const job = deps.createStreamJob({
        heartbeatSec,
        timeoutMs: body?.timeoutMs,
      });

      deps.runStreamJob(job, {
        targetUrl: url,
        headers,
        method,
        bodyBase64,
        clientIp: nodeReq.ip,
      });

      return c.json({
        jobId: job.id,
        heartbeatSec: job.heartbeatSec,
      });
    },
  );

  app.delete(
    "/proxy-stream-jobs/:jobId",
    deps.limiter,
    async (c) => {
      const nodeReq = c.env.nodeRequest;
      const nodeRes = c.env.nodeResponse;
      if (!(await deps.checkProxyAuth(nodeReq, nodeRes))) {
        return respondHandled(c);
      }

      const jobId = c.req.param("jobId");
      if (!deps.getStreamJob(jobId)) {
        return c.json({ success: true });
      }
      deps.abortStreamJob(jobId);
      return c.json({ success: true });
    },
  );

  return app;
}

export type ProxyRoutes = ReturnType<typeof createProxyRoutes>;