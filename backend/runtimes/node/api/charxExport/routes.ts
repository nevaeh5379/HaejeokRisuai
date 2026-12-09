import { Hono, type MiddlewareHandler } from "hono";
import { randomBytes } from "node:crypto";
import type { Request as BaseRequest, Response as NodeResponse } from "express";
import {
  respondHandled,
  type HonoBridgeBindings,
} from "../../http/honoBridge.ts";
import { toServerError } from "../../http/serverError.ts";
import type {
  CharxExportJob,
  LegacyObject,
} from "../../serverTypes.ts";

/**
 * Dependencies the CharX export routes reach through accessors. The job map
 * and the streaming export handler stay on the server side; the module
 * owns the job lifecycle bookkeeping verbatim.
 * CharX 내보내기 라우트가 접근기를 통해 도달하는 의존성입니다. 작업 맵과
 * 스트리밍 내보내기 핸들러는 서버 측에 남고, 모듈은 작업 수명 주기 기록을
 * 그대로 유지합니다.
 */
export interface CharxExportRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** The shared CharX job map. 공유되는 CharX 작업 맵입니다. */
  jobs: Map<string, CharxExportJob>;
  /** Drops expired jobs. 만료된 작업을 제거합니다. */
  pruneJobs: () => void;
  /** Maximum concurrent pending jobs. 동시에 대기할 수 있는 최대 작업 수입니다. */
  maxJobs: number;
  /** Job time-to-live in milliseconds. 작업 유효 기간(밀리초)입니다. */
  jobTtlMs: number;
  /** Normalizes one entry name, throwing when invalid. 하나의 항목 이름을
   * 정규화하며, 올바르지 않으면 예외를 던집니다. */
  normalizeEntryName: (value: unknown) => string;
  /** Streams the archive straight to the Node response. 아카이브를 원본 Node
   * 응답에 직접 스트리밍합니다. */
  handleExport: (
    req: BaseRequest,
    res: NodeResponse,
  ) => Promise<boolean>;
}

/**
 * Builds the CharX export routes (job creation, status, download, and the
 * legacy direct export). The download and legacy routes stream the archive
 * to the Node response themselves and hand the placeholder back to the
 * bridge, which skips sending it.
 * CharX 내보내기 라우트(작업 생성, 상태, 다운로드, 레거시 직접 내보내기)를
 * 만듭니다. 다운로드와 레거시 라우트는 아카이브를 원본 Node 응답에 자신이
 * 스트리밍하고 자리표시자를 브리지에 돌려주며, 브리지는 그 것을 보내는 것을
 * 건너뜁니다.
 *
 * @param deps - Middleware and job store accessors. 미들웨어와 작업 저장소
 *   접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createCharxExportRoutes(deps: CharxExportRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  app.post(
    "/charx-export/jobs",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      deps.pruneJobs();
      if (deps.jobs.size >= deps.maxJobs) {
        return c.json({ error: "Too many pending CharX exports" }, 429);
      }
      const body = (await c.req
        .json()
        .catch(() => undefined)) as LegacyObject | undefined;
      const entries = body?.entries;
      if (!Array.isArray(entries) || entries.length === 0) {
        return c.json({ error: "Invalid CharX export manifest" }, 400);
      }
      try {
        let inlineCharacters = 0;
        for (const entry of entries) {
          deps.normalizeEntryName(entry?.name);
          if (typeof entry?.source === "string") {
            const source = entry.source.replace(/\\/g, "/");
            if (
              !source.startsWith("assets/") ||
              source.includes("\0") ||
              source.split("/").includes("..")
            ) {
              throw new Error(`Invalid CharX asset source: ${entry.source}`);
            }
          } else if (typeof entry?.dataBase64 === "string") {
            inlineCharacters += entry.dataBase64.length;
          } else {
            throw new Error(
              `CharX entry has no source or inline data: ${entry?.name}`,
            );
          }
        }
        if (body?.previewSource !== undefined) {
          const previewSource = body.previewSource?.replace?.(/\\/g, "/");
          if (
            typeof previewSource !== "string" ||
            !previewSource.startsWith("assets/") ||
            previewSource.includes("\0") ||
            previewSource.split("/").includes("..")
          ) {
            throw new Error(
              `Invalid CharX JPEG preview source: ${body.previewSource}`,
            );
          }
        }
        if (inlineCharacters > 44 * 1024 * 1024) {
          throw new Error("CharX inline metadata exceeds 32MB");
        }
      } catch (error) {
        return c.json({ error: toServerError(error).message }, 400);
      }
      const id = randomBytes(24).toString("base64url");
      let resolveCompletion: () => void = () => { };
      const completion = new Promise<void>((resolve) => {
        resolveCompletion = resolve;
      });
      deps.jobs.set(id, {
        body: body as CharxExportJob["body"],
        status: "pending",
        error: null,
        completion,
        resolveCompletion,
        expiresAt: Date.now() + deps.jobTtlMs,
      });
      return c.json({ id, expiresInMs: deps.jobTtlMs });
    },
  );

  app.get(
    "/charx-export/jobs/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      deps.pruneJobs();
      const jobId = c.req.param("jobId");
      const job = deps.jobs.get(jobId);
      if (!job) {
        return c.json(
          { error: "CharX export job not found or expired" },
          404,
        );
      }
      if (job.status === "pending" || job.status === "streaming") {
        await job.completion;
      }

      const status = job.status;
      const error = job.error;
      if (status === "complete" || status === "error") {
        deps.jobs.delete(jobId);
      }
      return c.json({ status, error });
    },
  );

  app.get(
    "/charx-export/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      deps.pruneJobs();
      const jobId = c.req.param("jobId");
      const job = deps.jobs.get(jobId);
      if (!job) {
        return c.json(
          { error: "CharX export job not found or expired" },
          404,
        );
      }
      if (job.status !== "pending") {
        return c.json(
          { error: "CharX export download was already started" },
          409,
        );
      }
      job.status = "streaming";
      job.expiresAt = Number.POSITIVE_INFINITY;
      const nodeReq = c.env.nodeRequest;
      nodeReq.body = job.body;
      (nodeReq as LegacyObject).charxExportJob = job;
      const completed = await deps.handleExport(
        nodeReq,
        c.env.nodeResponse,
      );
      job.status = completed ? "complete" : "error";
      job.error ??= completed ? null : "CharX download failed";
      job.body = null;
      job.expiresAt = Date.now() + deps.jobTtlMs;
      job.resolveCompletion?.();
      job.resolveCompletion = null;
      // The handler streamed the archive to the Node response itself.
      // 핸들러는 아카이브를 원본 Node 응답에 자신이 스트리밍했다.
      return respondHandled(c);
    },
  );

  app.post(
    "/charx-export",
    deps.limiter,
    async (c) => {
      // The handler performs its own authentication and writes the archive
      // (or the error body) straight to the Node response.
      // 핸들러는 자기 인증을 수행하고 아카이브(또는 에러 본문)를 원본 Node
      // 응답에 직접 기록한다.
      await deps.handleExport(c.env.nodeRequest, c.env.nodeResponse);
      return respondHandled(c);
    },
  );

  return app;
}

export type CharxExportRoutes = ReturnType<typeof createCharxExportRoutes>;