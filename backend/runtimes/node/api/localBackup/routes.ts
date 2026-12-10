import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { isOctetStream, normalizeAuthHeader } from "../../http/headerValues.ts";
import { requestChunks } from "../../http/requestStream.ts";
import { toServerError } from "../../http/serverError.ts";
import type { LegacyObject, ServerError } from "../../serverTypes.ts";
import type { LocalBackupErrorMapping } from "../../backup/localBackupService.ts";

/** Dependencies for local backup routes. 로컬 백업 라우트의 의존성입니다. */
export interface LocalBackupRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  createImportJob: () => LegacyObject;
  importProgress: (jobId: string) => LegacyObject;
  importWait: (jobId: string) => Promise<LegacyObject>;
  authorizeDirectUpload: (jobId: string, uploadToken: string) => boolean;
  importStream: (
    jobId: string,
    chunks: AsyncIterable<Uint8Array>,
    options: { totalBytes: number; sourceClientId?: string },
  ) => Promise<LegacyObject>;
  appendUploadChunk: (
    jobId: string,
    offset: number,
    chunks: AsyncIterable<Uint8Array>,
    totalBytes: number,
  ) => Promise<LegacyObject>;
  finalizeUpload: (
    jobId: string,
    options: { sourceClientId?: string },
  ) => Promise<LegacyObject>;
  cancelImportJob: (jobId: string) => Promise<void>;
  createExportJob: (query: {
    mode?: string;
    pageSize?: string;
    fragmentRecords?: string;
  }) => LegacyObject;
  exportProgress: (jobId: string) => LegacyObject;
  exportWaitAndRemove: (jobId: string) => Promise<LegacyObject>;
  createExportResponse: (jobId: string) => Response;
  createDbStreamSession: () => Promise<LegacyObject>;
  appendDbStreamRecords: (
    sessionId: string,
    body: unknown,
  ) => Promise<LegacyObject>;
  finalizeDbStreamSession: (
    sessionId: string,
    manifest: unknown,
    sourceClientId: unknown,
  ) => Promise<LegacyObject>;
  cleanupDbStreamSession: (sessionId: string) => Promise<void>;
  mapError: (error: unknown) => LocalBackupErrorMapping | null;
}

function hasOctetStreamContentType(c: Context): boolean {
  return isOctetStream(c.req.header("content-type"));
}

function errorResponse(
  c: Context,
  error: unknown,
  mapError: (error: unknown) => LocalBackupErrorMapping | null,
): Response {
  const mapped = mapError(error);
  if (mapped) {
    return c.json(mapped.body, mapped.status as ContentfulStatusCode);
  }
  throw error;
}

/**
 * Builds the local backup routes.
 * 로컬 백업 라우트를 만듭니다.
 *
 * @param deps - Middleware and local backup services. 미들웨어와 로컬 백업
 *   서비스입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createLocalBackupRoutes(deps: LocalBackupRouteDependencies) {
  const app = new Hono();

  app.post(
    "/local-backup/import/jobs",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(deps.createImportJob()),
  );

  app.get(
    "/local-backup/import/jobs/:jobId/progress",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        return c.json(deps.importProgress(c.req.param("jobId")));
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.get(
    "/local-backup/import/jobs/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        return c.json(await deps.importWait(c.req.param("jobId")));
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.put("/local-backup/import/jobs/:jobId/file", deps.limiter, async (c) => {
    const jobId = c.req.param("jobId");
    const uploadToken = normalizeAuthHeader(
      c.req.header("x-risu-backup-upload-token"),
    );
    if (!deps.authorizeDirectUpload(jobId, uploadToken)) {
      return c.json(
        {
          error: "Invalid local backup upload token",
          code: "invalid_upload_token",
        },
        401,
      );
    }
    if (!hasOctetStreamContentType(c)) {
      return c.json(
        {
          error: "Content-Type must be application/octet-stream",
          code: "invalid_content_type",
        },
        415,
      );
    }

    const declaredLength = Number.parseInt(
      c.req.header("content-length") ?? "0",
      10,
    );
    const totalBytes =
      Number.isSafeInteger(declaredLength) && declaredLength > 0
        ? declaredLength
        : 0;
    try {
      return c.json(
        await deps.importStream(jobId, requestChunks(c.req.raw), {
          totalBytes,
          sourceClientId: c.req.header("x-risu-client-id"),
        }),
      );
    } catch (error) {
      const mapped = deps.mapError(error);
      if (mapped) {
        return c.json(mapped.body, mapped.status as ContentfulStatusCode);
      }
      const serverError = toServerError(error);
      return c.json(
        {
          error: error instanceof Error ? serverError.message : String(error),
          code: serverError.code ?? "local_backup_import_failed",
        },
        400,
      );
    }
  });

  app.put(
    "/local-backup/import/jobs/:jobId/chunks",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      if (!hasOctetStreamContentType(c)) {
        return c.json(
          {
            error: "Content-Type must be application/octet-stream",
            code: "invalid_content_type",
          },
          415,
        );
      }
      try {
        return c.json(
          await deps.appendUploadChunk(
            c.req.param("jobId"),
            Number(c.req.query("offset")),
            requestChunks(c.req.raw),
            Number(c.req.query("totalBytes")),
          ),
        );
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.post(
    "/local-backup/import/jobs/:jobId/finalize-upload",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        return c.json(
          await deps.finalizeUpload(c.req.param("jobId"), {
            sourceClientId: c.req.header("x-risu-client-id"),
          }),
        );
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.delete(
    "/local-backup/import/jobs/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        await deps.cancelImportJob(c.req.param("jobId"));
        return c.body(null, 204);
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.post(
    "/local-backup/export/jobs",
    deps.limiter,
    deps.requireAuth,
    async (c) =>
      c.json(
        deps.createExportJob({
          mode: c.req.query("mode"),
          pageSize: c.req.query("pageSize"),
          fragmentRecords: c.req.query("fragmentRecords"),
        }),
      ),
  );

  app.get(
    "/local-backup/export/jobs/:jobId/progress",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        return c.json(deps.exportProgress(c.req.param("jobId")));
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.get(
    "/local-backup/export/jobs/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        return c.json(await deps.exportWaitAndRemove(c.req.param("jobId")));
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.get(
    "/local-backup/export/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        return deps.createExportResponse(c.req.param("jobId"));
      } catch (error) {
        const mapped = deps.mapError(error);
        if (mapped) {
          return c.json(mapped.body, mapped.status as ContentfulStatusCode);
        }
        console.error("[Local backup] Streaming export failed:", error);
        return c.json({ error: toServerError(error).message }, 500);
      }
    },
  );

  app.post(
    "/local-backup/database-stream/sessions",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(await deps.createDbStreamSession()),
  );

  app.put(
    "/local-backup/database-stream/sessions/:sessionId/records",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        const body = await c.req.json().catch(() => undefined);
        return c.json(
          await deps.appendDbStreamRecords(c.req.param("sessionId"), body),
        );
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.post(
    "/local-backup/database-stream/sessions/:sessionId/finalize",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        const body = (await c.req.json().catch(() => undefined)) as
          LegacyObject | undefined;
        return c.json(
          await deps.finalizeDbStreamSession(
            c.req.param("sessionId"),
            body?.manifest,
            c.req.header("x-risu-client-id"),
          ),
        );
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  app.delete(
    "/local-backup/database-stream/sessions/:sessionId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        await deps.cleanupDbStreamSession(c.req.param("sessionId"));
        return c.body(null, 204);
      } catch (error) {
        return errorResponse(c, error, deps.mapError);
      }
    },
  );

  return app;
}

export type LocalBackupRoutes = ReturnType<typeof createLocalBackupRoutes>;
