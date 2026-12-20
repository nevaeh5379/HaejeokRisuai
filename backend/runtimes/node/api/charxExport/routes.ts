import { Hono, type MiddlewareHandler } from "hono";
import { randomBytes } from "node:crypto";
import type { CharxExportService } from "../../backup/charxExportService.ts";
import { toServerError } from "../../http/serverError.ts";
import type {
  CharxExportBody,
  CharxExportEntry,
  CharxExportJob,
} from "../../serverTypes.ts";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";

/** Dependencies for CharX export routes. CharX 내보내기 라우트의 의존성입니다. */
export interface CharxExportRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** CharX export service. CharX 내보내기 서비스입니다. */
  service: CharxExportService;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function toEntry(value: unknown): CharxExportEntry {
  const parsed = parseJsonObject(value);
  return {
    name: parsed ? optionalString(objectProperty(parsed, "name")) : undefined,
    source: parsed ? optionalString(objectProperty(parsed, "source")) : undefined,
    dataBase64: parsed
      ? optionalString(objectProperty(parsed, "dataBase64"))
      : undefined,
  };
}

function toBody(value: unknown): CharxExportBody {
  const parsed = parseJsonObject(value);
  const rawEntries = parsed ? objectProperty(parsed, "entries") : undefined;
  const entries = Array.isArray(rawEntries) ? rawEntries.map(toEntry) : [];
  return {
    entries,
    filename: parsed ? optionalString(objectProperty(parsed, "filename")) : undefined,
    previewSource: parsed
      ? optionalString(objectProperty(parsed, "previewSource"))
      : undefined,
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
 * CharX 내보내기 라우트를 만듭니다.
 *
 * @param deps - Middleware and CharX service. 미들웨어와 CharX 서비스입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createCharxExportRoutes(deps: CharxExportRouteDependencies) {
  const app = new Hono();
  registerJobRoutes(app, deps);
  registerDownloadRoutes(app, deps);
  return app;
}

export type CharxExportRoutes = ReturnType<typeof createCharxExportRoutes>;
