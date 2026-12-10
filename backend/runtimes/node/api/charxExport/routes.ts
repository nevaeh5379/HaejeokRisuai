import { Hono, type MiddlewareHandler } from "hono";
import { randomBytes } from "node:crypto";
import type { CharxExportService } from "../../backup/charxExportService.ts";
import { toServerError } from "../../http/serverError.ts";
import type {
  CharxExportBody,
  CharxExportJob,
  LegacyObject,
} from "../../serverTypes.ts";

/** Dependencies for CharX export routes. CharX 내보내기 라우트의 의존성입니다. */
export interface CharxExportRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** CharX export service. CharX 내보내기 서비스입니다. */
  service: CharxExportService;
}

/**
 * Builds the CharX export routes.
 * CharX 내보내기 라우트를 만듭니다.
 *
 * @param deps - Middleware and CharX service. 미들웨어와 CharX 서비스입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createCharxExportRoutes(deps: CharxExportRouteDependencies) {
  const app = new Hono();
  const { service } = deps;

  app.post("/charx-export/jobs", deps.limiter, deps.requireAuth, async (c) => {
    service.pruneJobs();
    if (service.jobs.size >= service.maxJobs) {
      return c.json({ error: "Too many pending CharX exports" }, 429);
    }
    const body = (await c.req.json().catch(() => undefined)) as
      LegacyObject | undefined;
    try {
      service.validateManifest(body as CharxExportBody);
    } catch (error) {
      return c.json({ error: toServerError(error).message }, 400);
    }
    const id = randomBytes(24).toString("base64url");
    let resolveCompletion: () => void = () => {};
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    service.jobs.set(id, {
      body: body as CharxExportJob["body"],
      status: "pending",
      error: null,
      completion,
      resolveCompletion,
      expiresAt: Date.now() + service.jobTtlMs,
    });
    return c.json({ id, expiresInMs: service.jobTtlMs });
  });

  app.get(
    "/charx-export/jobs/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      service.pruneJobs();
      const jobId = c.req.param("jobId");
      const job = service.jobs.get(jobId);
      if (!job) {
        return c.json({ error: "CharX export job not found or expired" }, 404);
      }
      if (job.status === "pending" || job.status === "streaming") {
        await job.completion;
      }
      const status = job.status;
      const error = job.error;
      if (status === "complete" || status === "error") {
        service.jobs.delete(jobId);
      }
      return c.json({ status, error });
    },
  );

  app.get("/charx-export/:jobId", deps.limiter, deps.requireAuth, async (c) => {
    service.pruneJobs();
    const jobId = c.req.param("jobId");
    const job = service.jobs.get(jobId);
    if (!job) {
      return c.json({ error: "CharX export job not found or expired" }, 404);
    }
    if (job.status !== "pending" || !job.body) {
      return c.json(
        { error: "CharX export download was already started" },
        409,
      );
    }
    job.status = "streaming";
    job.expiresAt = Number.POSITIVE_INFINITY;

    let prepared;
    try {
      prepared = await service.prepare(job.body);
    } catch (error) {
      job.status = "error";
      job.error = toServerError(error).message;
      job.body = null;
      job.expiresAt = Date.now() + service.jobTtlMs;
      job.resolveCompletion?.();
      job.resolveCompletion = null;
      return c.json({ error: toServerError(error).message }, 400);
    }

    return service.stream(prepared, (error) => {
      job.status = error ? "error" : "complete";
      job.error = error ? toServerError(error).message : null;
      job.body = null;
      job.expiresAt = Date.now() + service.jobTtlMs;
      job.resolveCompletion?.();
      job.resolveCompletion = null;
    });
  });

  app.post("/charx-export", deps.limiter, deps.requireAuth, async (c) => {
    const body = (await c.req.json().catch(() => undefined)) as
      LegacyObject | undefined;
    let prepared;
    try {
      prepared = await service.prepare(body as CharxExportBody);
    } catch (error) {
      return c.json({ error: toServerError(error).message }, 400);
    }
    return service.stream(prepared);
  });

  return app;
}

export type CharxExportRoutes = ReturnType<typeof createCharxExportRoutes>;
