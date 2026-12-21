import { Hono, type MiddlewareHandler } from "hono";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { CharxExportService } from "../../backup/charxExportService.ts";
import { toServerError } from "../../http/serverError.ts";
import type {
  CharxExportBody,
  CharxExportEntry,
  CharxExportJob,
} from "../../serverTypes.ts";

const charxExportEntrySchema = z.object({
  name: z.string().optional().catch(undefined),
  source: z.string().optional().catch(undefined),
  dataBase64: z.string().optional().catch(undefined),
});

const charxExportBodySchema = z.object({
  entries: z.array(z.unknown()).optional().catch(undefined),
  filename: z.string().optional().catch(undefined),
  previewSource: z.string().optional().catch(undefined),
});

/** Dependencies for CharX export routes. CharX 내보내기 라우트의 의존성. */
export interface CharxExportRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어. */
  requireAuth: MiddlewareHandler;
  /** CharX export service. CharX 내보내기 서비스. */
  service: CharxExportService;
}

function toEntry(value: unknown): CharxExportEntry {
  const parsed = charxExportEntrySchema.safeParse(value);
  if (!parsed.success) {
    return { name: undefined, source: undefined, dataBase64: undefined };
  }
  return {
    name: parsed.data.name,
    source: parsed.data.source,
    dataBase64: parsed.data.dataBase64,
  };
}

function toBody(value: unknown): CharxExportBody {
  const parsed = charxExportBodySchema.safeParse(value);
  if (!parsed.success) {
    return { entries: [], filename: undefined, previewSource: undefined };
  }
  return {
    entries: (parsed.data.entries ?? []).map(toEntry),
    filename: parsed.data.filename,
    previewSource: parsed.data.previewSource,
  };
}

async function readBody(c: { req: { json(): Promise<unknown> } }) {
  return toBody(await c.req.json().catch(() => undefined));
}

function finishJob(service: CharxExportService, job: CharxExportJob, error?: unknown) {
  job.status = error ? "error" : "complete";
  job.error = error ? toServerError(error).message : null;
  job.body = null;
  job.expiresAt = Date.now() + service.jobTtlMs;
  job.resolveCompletion?.();
  job.resolveCompletion = null;
}

function registerJobRoutes(
  app: Hono,
  deps: CharxExportRouteDependencies,
): void {
  const { service } = deps;
  app.post("/charx-export/jobs", deps.limiter, deps.requireAuth, async (c) => {
    service.pruneJobs();
    if (service.jobs.size >= service.maxJobs) {
      return c.json({ error: "Too many pending CharX exports" }, 429);
    }
    const body = await readBody(c);
    try {
      service.validateManifest(body);
    } catch (error) {
      return c.json({ error: toServerError(error).message }, 400);
    }
    const id = randomBytes(24).toString("base64url");
    let resolveCompletion: () => void = () => {};
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    service.jobs.set(id, {
      body,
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
}

function registerDownloadRoutes(
  app: Hono,
  deps: CharxExportRouteDependencies,
): void {
  const { service } = deps;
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
      finishJob(service, job, error);
      return c.json({ error: toServerError(error).message }, 400);
    }
    return service.stream(prepared, (error) => finishJob(service, job, error));
  });

  app.post("/charx-export", deps.limiter, deps.requireAuth, async (c) => {
    const body = await readBody(c);
    let prepared;
    try {
      prepared = await service.prepare(body);
    } catch (error) {
      return c.json({ error: toServerError(error).message }, 400);
    }
    return service.stream(prepared);
  });
}

/**
 * Builds the CharX export routes.
 * CharX 내보내기 라우트를 생성한다.
 *
 * @param deps - Middleware and CharX service. 미들웨어와 CharX 서비스.
 * @returns Route app to mount under `/api`. `/api` 아래에 마운트할 라우트 앱.
 */
export function createCharxExportRoutes(deps: CharxExportRouteDependencies) {
  const app = new Hono();
  registerJobRoutes(app, deps);
  registerDownloadRoutes(app, deps);
  return app;
}

export type CharxExportRoutes = ReturnType<typeof createCharxExportRoutes>;
