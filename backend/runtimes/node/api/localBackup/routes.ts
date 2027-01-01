import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { DB_STREAM_VERSION } from "../../../../../shared/backup/src/stream/databaseBackup.ts";
import {
  nonNegativeSafeIntegerSchema,
  positiveSafeIntegerSchema,
} from "../../../../../shared/protocol/domain/primitives.ts";
import { isOctetStream, normalizeAuthHeader } from "../../http/headerValues.ts";
import { readHonoJson } from "../../boundaries/httpJson.ts";
import { requestChunks } from "../../http/requestStream.ts";
import { toServerError } from "../../http/serverError.ts";
import type {
  LocalBackupDatabaseStreamSession,
  LocalBackupExportJobCompletion,
  LocalBackupExportJobCreated,
  LocalBackupExportJobProgress,
  LocalBackupImportJobCompletion,
  LocalBackupImportJobCreated,
  LocalBackupImportJobProgress,
  LocalBackupImportUploadState,
} from "../../../../../shared/backup/src/protocol/api.ts";
import {
  dbStreamRecordsInputSchema,
  type DbStreamRecordsInput,
  type LocalBackupDbStreamFinalizeResponse,
  type LocalBackupErrorMapping,
} from "../../backup/localBackupService.ts";

const nonNegativeSafeIntSchema = nonNegativeSafeIntegerSchema;

const positiveSafeIntSchema = positiveSafeIntegerSchema;

const dbStreamManifestCountsSchema = z.strictObject({
  meta: nonNegativeSafeIntSchema.optional(),
  "author-note": nonNegativeSafeIntSchema.optional(),
  "author-note-settings": nonNegativeSafeIntSchema.optional(),
  setting: nonNegativeSafeIntSchema.optional(),
  "plugin-storage": nonNegativeSafeIntSchema.optional(),
  plugin: nonNegativeSafeIntSchema.optional(),
  module: nonNegativeSafeIntSchema.optional(),
  preset: nonNegativeSafeIntSchema.optional(),
  character: nonNegativeSafeIntSchema.optional(),
  chat: nonNegativeSafeIntSchema.optional(),
  branch: nonNegativeSafeIntSchema.optional(),
  "active-branch": nonNegativeSafeIntSchema.optional(),
  message: nonNegativeSafeIntSchema.optional(),
});

const dbStreamManifestFields = {
  revision: nonNegativeSafeIntSchema,
  totalFragments: positiveSafeIntSchema,
  totalRecords: positiveSafeIntSchema,
  counts: dbStreamManifestCountsSchema,
};

const dbStreamManifestSchema = z.union([
  z.strictObject({
    format: z.literal("haejeok-stream-manifest"),
    version: z.literal(DB_STREAM_VERSION),
    complete: z.literal(true).optional(),
    ...dbStreamManifestFields,
  }),
  z.strictObject({
    format: z.literal("risu-portable-database-stream"),
    version: z.literal(1),
    complete: z.literal(true),
    ...dbStreamManifestFields,
  }),
]);
export type DbStreamManifest = z.infer<typeof dbStreamManifestSchema>;

const dbStreamFinalizeBodySchema = z.strictObject({
  manifest: dbStreamManifestSchema.optional(),
});

/** Dependencies for local backup routes. 로컬 백업 라우트의 의존성. */
export interface LocalBackupRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  createImportJob: () => LocalBackupImportJobCreated;
  importProgress: (jobId: string) => LocalBackupImportJobProgress;
  importWait: (jobId: string) => Promise<LocalBackupImportJobCompletion>;
  authorizeDirectUpload: (jobId: string, uploadToken: string) => boolean;
  importStream: (
    jobId: string,
    chunks: AsyncIterable<Uint8Array>,
    options: { totalBytes: number; sourceClientId?: string },
  ) => Promise<LocalBackupImportJobCompletion>;
  appendUploadChunk: (
    jobId: string,
    offset: number,
    chunks: AsyncIterable<Uint8Array>,
    totalBytes: number,
  ) => Promise<LocalBackupImportUploadState>;
  finalizeUpload: (
    jobId: string,
    options: { sourceClientId?: string },
  ) => Promise<LocalBackupImportJobCompletion>;
  cancelImportJob: (jobId: string) => Promise<void>;
  createExportJob: (query: {
    mode?: string;
    pageSize?: string;
    fragmentRecords?: string;
  }) => LocalBackupExportJobCreated;
  exportProgress: (jobId: string) => LocalBackupExportJobProgress;
  exportWaitAndRemove: (jobId: string) => Promise<LocalBackupExportJobCompletion>;
  createExportResponse: (jobId: string) => Response;
  createDbStreamSession: () => Promise<LocalBackupDatabaseStreamSession>;
  appendDbStreamRecords: (
    sessionId: string,
    body: DbStreamRecordsInput,
  ) => Promise<LocalBackupDatabaseStreamSession>;
  finalizeDbStreamSession: (
    sessionId: string,
    manifest: DbStreamManifest | undefined,
    sourceClientId: string | undefined,
  ) => Promise<LocalBackupDbStreamFinalizeResponse>;
  cleanupDbStreamSession: (sessionId: string) => Promise<void>;
  mapError: (error: Error) => LocalBackupErrorMapping | null;
}

function responseStatus(status: number): ContentfulStatusCode {
  if (status === 400) return 400;
  if (status === 401) return 401;
  if (status === 404) return 404;
  if (status === 409) return 409;
  if (status === 413) return 413;
  if (status === 415) return 415;
  if (status === 429) return 429;
  return 500;
}

function hasOctetStreamContentType(c: Context): boolean {
  return isOctetStream(c.req.header("content-type"));
}

function errorResponse(
  c: Context,
  error: Error,
  mapError: (error: Error) => LocalBackupErrorMapping | null,
): Response {
  const mapped = mapError(error);
  if (mapped) return c.json(mapped.body, responseStatus(mapped.status));
  throw error;
}

function registerImportRoutes(app: Hono, deps: LocalBackupRouteDependencies): void {
  app.post(
    "/local-backup/import/jobs",
    deps.limiter,
    deps.requireAuth,
    (c) => c.json(deps.createImportJob()),
  );
  app.get(
    "/local-backup/import/jobs/:jobId/progress",
    deps.limiter,
    deps.requireAuth,
    (c) => {
      try {
        return c.json(deps.importProgress(c.req.param("jobId")));
      } catch (error) {
        return errorResponse(c, toServerError(error), deps.mapError);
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
        return errorResponse(c, toServerError(error), deps.mapError);
      }
    },
  );
}

function uploadGuard(
  deps: LocalBackupRouteDependencies,
  c: Context,
  jobId: string,
  uploadToken: string,
): Response | null {
  if (!deps.authorizeDirectUpload(jobId, uploadToken)) {
    return c.json(
      { error: "Invalid local backup upload token", code: "invalid_upload_token" },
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
  return null;
}

function declaredTotalBytes(c: Context): number {
  const declaredLength = Number.parseInt(
    c.req.header("content-length") ?? "0",
    10,
  );
  return Number.isSafeInteger(declaredLength) && declaredLength > 0
    ? declaredLength
    : 0;
}

async function importStream(
  deps: LocalBackupRouteDependencies,
  c: Context,
): Promise<Response> {
  const jobId = c.req.param("jobId") ?? "";
  const uploadToken = normalizeAuthHeader(
    c.req.header("x-risu-backup-upload-token"),
  );
  const guard = uploadGuard(deps, c, jobId, uploadToken);
  if (guard) return guard;
  const totalBytes = declaredTotalBytes(c);
  try {
    return c.json(
      await deps.importStream(jobId, requestChunks(c.req.raw), {
        totalBytes,
        sourceClientId: c.req.header("x-risu-client-id"),
      }),
    );
  } catch (error) {
    const serverError = toServerError(error);
    const mapped = deps.mapError(serverError);
    if (mapped) return c.json(mapped.body, responseStatus(mapped.status));
    return c.json(
      {
        error: error instanceof Error ? serverError.message : String(error),
        code: serverError.code ?? "local_backup_import_failed",
      },
      400,
    );
  }
}

function registerFinalUploadRoutes(app: Hono, deps: LocalBackupRouteDependencies): void {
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
        return errorResponse(c, toServerError(error), deps.mapError);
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
        return errorResponse(c, toServerError(error), deps.mapError);
      }
    },
  );
}

function registerUploadRoutes(app: Hono, deps: LocalBackupRouteDependencies): void {
  app.put(
    "/local-backup/import/jobs/:jobId/file",
    deps.limiter,
    (c) => importStream(deps, c),
  );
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
        return errorResponse(c, toServerError(error), deps.mapError);
      }
    },
  );
}

function registerExportRoutes(app: Hono, deps: LocalBackupRouteDependencies): void {
  app.post(
    "/local-backup/export/jobs",
    deps.limiter,
    deps.requireAuth,
    (c) =>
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
    (c) => {
      try {
        return c.json(deps.exportProgress(c.req.param("jobId")));
      } catch (error) {
        return errorResponse(c, toServerError(error), deps.mapError);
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
        return errorResponse(c, toServerError(error), deps.mapError);
      }
    },
  );
  app.get(
    "/local-backup/export/:jobId",
    deps.limiter,
    deps.requireAuth,
    (c) => {
      try {
        return deps.createExportResponse(c.req.param("jobId"));
      } catch (error) {
        const serverError = toServerError(error);
        const mapped = deps.mapError(serverError);
        if (mapped) return c.json(mapped.body, responseStatus(mapped.status));
        console.error("[Local backup] Streaming export failed:", serverError);
        return c.json({ error: serverError.message }, 500);
      }
    },
  );
}

function registerDatabaseStreamRoutes(
  app: Hono,
  deps: LocalBackupRouteDependencies,
): void {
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
        const body = (await readHonoJson(c, dbStreamRecordsInputSchema)) ?? {};
        return c.json(
          await deps.appendDbStreamRecords(c.req.param("sessionId"), body),
        );
      } catch (error) {
        return errorResponse(c, toServerError(error), deps.mapError);
      }
    },
  );
  app.post(
    "/local-backup/database-stream/sessions/:sessionId/finalize",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        const parsed = await readHonoJson(c, dbStreamFinalizeBodySchema);
        return c.json(
          await deps.finalizeDbStreamSession(
            c.req.param("sessionId"),
            parsed?.manifest,
            c.req.header("x-risu-client-id"),
          ),
        );
      } catch (error) {
        return errorResponse(c, toServerError(error), deps.mapError);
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
        return errorResponse(c, toServerError(error), deps.mapError);
      }
    },
  );
}

/** Builds the local backup routes. 로컬 백업 라우트를 생성한다. */
export function createLocalBackupRoutes(deps: LocalBackupRouteDependencies) {
  const app = new Hono();
  registerImportRoutes(app, deps);
  registerUploadRoutes(app, deps);
  registerFinalUploadRoutes(app, deps);
  registerExportRoutes(app, deps);
  registerDatabaseStreamRoutes(app, deps);
  return app;
}

export type LocalBackupRoutes = ReturnType<typeof createLocalBackupRoutes>;
