import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { getClientAddress } from "../../http/clientAddress.ts";
import type {
  AuthEvaluation,
  ProxyStreamArgs,
  ProxyStreamJob,
} from "../../serverTypes.ts";

const proxyStreamBodySchema = z.strictObject({
  url: z.string().optional(),
  method: z.string().optional(),
  bodyBase64: z.string().optional(),
  heartbeatSec: z.union([z.number(), z.string()]).optional(),
  timeoutMs: z.union([z.number(), z.string()]).optional(),
  headers: z.record(z.string(), z.string()).optional(),
});
type ProxyStreamBody = z.infer<typeof proxyStreamBodySchema>;

/** Dependencies for reverse, hub, and streaming proxy routes. */
export interface ProxyRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  authorizeRequest: (request: Request) => Promise<AuthEvaluation>;
  reverseProxy: (request: Request, clientIp: string) => Promise<Response>;
  hubProxy: (request: Request) => Promise<Response>;
  sanitizeTargetUrl: (url: string) => string | null;
  normalizeForwardHeaders: (
    input: Record<string, string> | undefined,
  ) => Record<string, string>;
  normalizeHeartbeatSec: (heartbeatSec: number) => number;
  createStreamJob: (input: {
    heartbeatSec: number;
    timeoutMs: number | string | undefined;
  }) => ProxyStreamJob;
  runStreamJob: (job: ProxyStreamJob, input: ProxyStreamArgs) => void;
  abortStreamJob: (jobId: string) => void;
  getStreamJob: (jobId: string) => ProxyStreamJob | undefined;
  getStreamJobCount: () => number;
  maxBodyBase64Bytes: number;
  maxActiveJobs: number;
}

function jsonStatus(status: number): ContentfulStatusCode {
  if (status === 400) return 400;
  if (status === 401) return 401;
  if (status === 403) return 403;
  if (status === 404) return 404;
  if (status === 409) return 409;
  if (status === 413) return 413;
  if (status === 429) return 429;
  return 500;
}

async function handleHubProxy(
  deps: ProxyRouteDependencies,
  c: Context,
): Promise<Response> {
  if (c.req.header("authorization") === "X-Node-Server-Auth") {
    const auth = await deps.authorizeRequest(c.req.raw);
    if (!auth.ok) {
      return c.json({ error: auth.error }, jsonStatus(auth.status));
    }
  }
  return deps.hubProxy(c.req.raw);
}

/**
 * Parses an optional JSON request body with `proxyStreamBodySchema`, treating an empty body as `{}`.
 * 선택적 JSON 요청 본문을 `proxyStreamBodySchema`로 파싱하며 빈 본문은 `{}`로 취급한다.
 */
async function readProxyStreamBody(
  c: Context,
): Promise<ProxyStreamBody | Response> {
  const rawText = await c.req.text();
  if (rawText.trim().length === 0) return {};
  try {
    const parsed = proxyStreamBodySchema.safeParse(JSON.parse(rawText));
    if (!parsed.success) {
      return c.json({ error: z.prettifyError(parsed.error) }, 400);
    }
    return parsed.data;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
}

async function createStreamJob(
  deps: ProxyRouteDependencies,
  c: Context,
) {
  const body = await readProxyStreamBody(c);
  if (body instanceof Response) return body;
  const rawUrl = body.url ?? "";
  const url = deps.sanitizeTargetUrl(
    decodeURIComponent(encodeURIComponent(rawUrl)),
  );
  if (!url) {
    return Response.json(
      {
        error:
          "Invalid target URL. Only local/private network http(s) endpoints are allowed.",
      },
      { status: 400 },
    );
  }
  const method = (body.method ?? "").toUpperCase() || "POST";
  if (!["POST", "GET", "PUT", "DELETE", "PATCH"].includes(method)) {
    return Response.json({ error: "Invalid method" }, { status: 400 });
  }
  const bodyBase64 = body.bodyBase64 ?? "";
  if (bodyBase64.length > deps.maxBodyBase64Bytes) {
    return Response.json({ error: "Request body too large" }, { status: 413 });
  }
  if (deps.getStreamJobCount() >= deps.maxActiveJobs) {
    return Response.json(
      { error: "Too many active stream jobs. Retry shortly." },
      { status: 429 },
    );
  }
  const job = deps.createStreamJob({
    heartbeatSec: deps.normalizeHeartbeatSec(Number(body.heartbeatSec)),
    timeoutMs: body.timeoutMs,
  });
  deps.runStreamJob(job, {
    targetUrl: url,
    headers: deps.normalizeForwardHeaders(body.headers),
    method,
    bodyBase64,
    clientIp: getClientAddress(c),
  });
  return Response.json({
    jobId: job.id,
    heartbeatSec: job.heartbeatSec,
  });
}

/**
 * Builds the reverse proxy, hub proxy, and stream-job routes.
 * 리버스 프록시·허브 프록시·스트림 작업 라우트를 만듭니다.
 */
export function createProxyRoutes(deps: ProxyRouteDependencies) {
  const app = new Hono();
  const proxyHandler = async (c: Context) =>
    deps.reverseProxy(c.req.raw, getClientAddress(c));
  const hubHandler = async (c: Context) => handleHubProxy(deps, c);

  app.get("/proxy", deps.limiter, deps.requireAuth, proxyHandler);
  app.get("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.get("/hub-proxy/*", deps.limiter, hubHandler);
  app.post("/proxy", deps.limiter, deps.requireAuth, proxyHandler);
  app.post("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.put("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.patch("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.delete("/proxy2", deps.limiter, deps.requireAuth, proxyHandler);
  app.post("/hub-proxy/*", deps.limiter, hubHandler);
  app.post(
    "/proxy-stream-jobs",
    deps.limiter,
    deps.requireAuth,
    (c) => createStreamJob(deps, c),
  );
  app.delete(
    "/proxy-stream-jobs/:jobId",
    deps.limiter,
    deps.requireAuth,
    (c) => {
      const jobId = c.req.param("jobId");
      if (!deps.getStreamJob(jobId)) return c.json({ success: true });
      deps.abortStreamJob(jobId);
      return c.json({ success: true });
    },
  );
  return app;
}

export type ProxyRoutes = ReturnType<typeof createProxyRoutes>;
