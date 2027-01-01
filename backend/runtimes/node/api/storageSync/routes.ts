import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { storageSyncDirectionSchema } from "../../../../../shared/protocol/domain/storageSyncSchemas.ts";
import {
  StorageSyncRevisionConflictError,
  StorageSyncValidationError,
  type StorageSyncSession,
  type StorageSyncSessionInput,
  type StorageSyncSummary,
} from "../../sync/storageSync.ts";
import {
  StorageSyncAssetError,
  type ManifestAssetInput,
  type SerializedAssetPlan,
  type StagedAsset,
} from "../../sync/storageSyncStaging.ts";
import {
  StorageSyncSqlError,
  type SerializedSqlPlan,
  type SqlStreamPlanInput,
} from "../../sync/storageSyncSqlStaging.ts";
import type { StorageSyncSqlValidationResult } from "../../sync/storageSyncSqlRecords.ts";
import {
  StorageSyncFinalizeError,
  type FinalizePreflightResult,
} from "../../sync/storageSyncFinalize.ts";
import type { StorageSyncFinalizeResponse } from "../../sync/storageSyncService.ts";
import { StorageSyncRecoveryError } from "../../sync/storageSyncRecovery.ts";
import { readErrorCode } from "../../boundaries/error.ts";
import { safeReadHonoJson } from "../../boundaries/httpJson.ts";
import { toServerError } from "../../http/serverError.ts";
import { requestChunks } from "../../http/requestStream.ts";
import type { ServerError } from "../../serverTypes.ts";

const createSessionBodySchema = z.strictObject({
  direction: storageSyncDirectionSchema,
  expectedRevision: z.number().int().nonnegative(),
  peerRevision: z.number().int().nonnegative().nullable().optional(),
});

const assetPlanBodySchema = z.strictObject({
  assets: z.array(
    z.strictObject({
      key: z.string().min(1),
      size: z.number().int().nonnegative(),
      sha256: z.string(),
    }),
  ),
});

const sqlPlanBodySchema = z.strictObject({
  formatVersion: z.number().int(),
  size: z.number().int().nonnegative(),
  recordCount: z.number().int().nonnegative(),
  sha256: z.string(),
});

/** Dependencies the storage-sync routes reach through accessors. */
export interface StorageSyncRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  getSummary: () => Promise<StorageSyncSummary>;
  createSession: (input: StorageSyncSessionInput) => StorageSyncSession;
  getSyncSession: (sessionId: string) => Promise<StorageSyncSession | null>;
  getRawSession: (sessionId: string) => StorageSyncSession | undefined;
  cancelSession: (sessionId: string) => void;
  planAssets: (
    session: StorageSyncSession,
    assets: readonly ManifestAssetInput[],
  ) => Promise<SerializedAssetPlan>;
  getAssetPlan: (session: StorageSyncSession) => SerializedAssetPlan;
  writeAssetChunk: (
    session: StorageSyncSession,
    assetId: string,
    offset: number,
    body: Buffer,
  ) => Promise<StagedAsset>;
  planSql: (
    session: StorageSyncSession,
    body: SqlStreamPlanInput,
  ) => Promise<SerializedSqlPlan>;
  getSqlPlan: (session: StorageSyncSession) => SerializedSqlPlan;
  writeSqlChunk: (
    session: StorageSyncSession,
    offset: number,
    body: Buffer,
  ) => Promise<SerializedSqlPlan>;
  validateSql: (
    session: StorageSyncSession,
  ) => Promise<StorageSyncSqlValidationResult>;
  preflightFinalize: (
    session: StorageSyncSession,
  ) => Promise<FinalizePreflightResult>;
  finalizeSync: (
    session: StorageSyncSession,
  ) => Promise<StorageSyncFinalizeResponse>;
  chunkSizeBytes: number;
}

function responseStatus(status: number): ContentfulStatusCode {
  if (status === 400) return 400;
  if (status === 409) return 409;
  if (status === 413) return 413;
  if (status === 415) return 415;
  if (status === 422) return 422;
  if (status === 423) return 423;
  if (status === 429) return 429;
  return 500;
}

function respondAssetError(c: Context, error: ServerError): Response {
  const code = typeof error.code === "string" ? error.code : "storage_sync_asset_error";
  const conflictCodes = ["offset_mismatch", "asset_upload_in_progress"];
  const validationCodes = ["too_many_uploads", "asset_checksum_mismatch"];
  let status = 400;
  if (conflictCodes.includes(code)) status = 409;
  else if (validationCodes.includes(code)) status = 422;
  return c.json(
    { error: toServerError(error).message, code },
    responseStatus(status),
  );
}

function respondSqlError(c: Context, error: ServerError): Response {
  const code = typeof error.code === "string" ? error.code : "storage_sync_sql_error";
  const validationCodes = [
    "invalid_sql_",
    "unsupported_sql_record",
    "unterminated_sql_record",
    "sql_record_too_large",
    "sql_record_count_mismatch",
    "sql_source_revision_mismatch",
  ];
  const conflictCodes = [
    "offset_mismatch",
    "sql_upload_in_progress",
    "assets_not_ready",
    "sql_not_ready",
  ];
  const validation = validationCodes.some(
    (prefix) => code === prefix || code.startsWith(prefix),
  );
  let status = 400;
  if (conflictCodes.includes(code)) status = 409;
  else if (validation) status = 422;
  const body: { error: string; code: string; recordIndex?: number } = {
    error: toServerError(error).message,
    code,
  };
  const recordIndex = error.recordIndex;
  if (
    recordIndex !== undefined &&
    Number.isSafeInteger(recordIndex) &&
    recordIndex >= 0
  ) {
    body.recordIndex = recordIndex;
  }
  return c.json(body, responseStatus(status));
}

function respondFinalizeError(c: Context, error: ServerError): Response {
  const code =
    typeof error.code === "string"
      ? error.code
      : "storage_sync_finalize_error";
  const conflictCodes = [
    "target_changed",
    "source_revision_mismatch",
    "sql_not_ready",
    "assets_not_ready",
  ];
  let status = 500;
  if (code === "finalize_in_progress") status = 423;
  else if (conflictCodes.includes(code)) status = 409;
  else if (code === "invalid_finalize_session") status = 400;
  const body: { error: string; code: string; currentRevision?: number } = {
    error: toServerError(error).message,
    code,
  };
  if (Number.isSafeInteger(error.currentRevision)) {
    body.currentRevision = error.currentRevision;
  }
  return c.json(body, responseStatus(status));
}

async function collectChunkBody(
  request: Request,
  limitBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of requestChunks(request)) {
    const buf = Buffer.from(chunk);
    total += buf.length;
    if (total > limitBytes) throw entityTooLargeError();
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function entityTooLargeError(): ServerError {
  const error: ServerError = new Error("request entity too large");
  error.type = "entity.too.large";
  error.status = 413;
  return error;
}

async function readSession(
  deps: StorageSyncRouteDependencies,
  c: Context,
): Promise<StorageSyncSession | null> {
  return (await deps.getSyncSession(c.req.param("sessionId") ?? "")) ?? null;
}

function sessionNotFound(c: Context): Response {
  return c.json(
    { error: "Storage sync session not found or expired" },
    404,
  );
}

async function handleCreateSession(
  deps: StorageSyncRouteDependencies,
  c: Context,
): Promise<Response> {
  try {
    const summary = await deps.getSummary();
    const parsed = await safeReadHonoJson(c, createSessionBodySchema);
    if (parsed === null) {
      return c.json(
        { error: "Invalid JSON body", code: "invalid_sync_session" },
        400,
      );
    }
    if (!parsed.success) {
      return c.json(
        { error: z.prettifyError(parsed.error), code: "invalid_sync_session" },
        400,
      );
    }
    const session = deps.createSession({
      direction: parsed.data.direction,
      expectedRevision: parsed.data.expectedRevision,
      peerRevision: parsed.data.peerRevision ?? null,
      summary,
    });
    return c.json(session, 201);
  } catch (error) {
    if (error instanceof StorageSyncRevisionConflictError) {
      return c.json(
        {
          error: toServerError(error).message,
          code: "revision_conflict",
          currentRevision: Number.isSafeInteger(error.currentRevision)
            ? error.currentRevision
            : undefined,
        },
        409,
      );
    }
    if (error instanceof StorageSyncValidationError) {
      return c.json(
        { error: toServerError(error).message, code: "invalid_sync_session" },
        400,
      );
    }
    throw error;
  }
}

function registerSessionRoutes(app: Hono, deps: StorageSyncRouteDependencies): void {
  app.get("/storage-sync/summary", deps.limiter, deps.requireAuth, async (c) =>
    c.json(await deps.getSummary()),
  );
  app.post(
    "/storage-sync/sessions",
    deps.limiter,
    deps.requireAuth,
    (c) => handleCreateSession(deps, c),
  );
  app.get(
    "/storage-sync/sessions/:sessionId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await readSession(deps, c);
      if (!session) return sessionNotFound(c);
      return c.json(session);
    },
  );
}

function registerAssetPlanRoutes(app: Hono, deps: StorageSyncRouteDependencies): void {
  app.post(
    "/storage-sync/sessions/:sessionId/assets/plan",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await readSession(deps, c);
      if (!session) return sessionNotFound(c);
      try {
        const parsed = await safeReadHonoJson(c, assetPlanBodySchema);
        if (parsed === null) {
          return c.json(
            {
              error: "Invalid JSON body",
              code: "invalid_asset_manifest",
            },
            400,
          );
        }
        if (!parsed.success) {
          return c.json(
            {
              error: z.prettifyError(parsed.error),
              code: "invalid_asset_manifest",
            },
            400,
          );
        }
        return c.json(await deps.planAssets(session, parsed.data.assets));
      } catch (error) {
        if (error instanceof StorageSyncAssetError) {
          return respondAssetError(c, toServerError(error));
        }
        throw error;
      }
    },
  );
  app.get(
    "/storage-sync/sessions/:sessionId/assets/plan",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await readSession(deps, c);
      if (!session) return sessionNotFound(c);
      try {
        return c.json(deps.getAssetPlan(session));
      } catch (error) {
        if (error instanceof StorageSyncAssetError) {
          return respondAssetError(c, toServerError(error));
        }
        throw error;
      }
    },
  );
}

async function uploadAssetChunk(
  deps: StorageSyncRouteDependencies,
  c: Context,
): Promise<Response> {
  const session = await readSession(deps, c);
  if (!session) return sessionNotFound(c);
  const contentType = c.req.header("content-type") ?? "";
  if (
    contentType.split(";")[0].trim().toLowerCase() !==
    "application/octet-stream"
  ) {
    return c.json(
      { error: "Content-Type must be application/octet-stream" },
      415,
    );
  }
  let body: Buffer;
  try {
    body = await collectChunkBody(c.req.raw, deps.chunkSizeBytes);
  } catch (error) {
    if (toServerError(error).type === "entity.too.large") {
      return c.json(
        {
          error: "Request payload exceeds the configured 100mb limit",
          code: "payload_too_large",
        },
        413,
      );
    }
    throw error;
  }
  try {
    const asset = await deps.writeAssetChunk(
      session,
      c.req.param("assetId") ?? "",
      Number(c.req.query("offset")),
      body,
    );
    return c.json({
      id: asset.id,
      offset: asset.offset,
      state: asset.state,
      status: session.status,
    });
  } catch (error) {
    if (error instanceof StorageSyncAssetError) {
      return respondAssetError(c, toServerError(error));
    }
    throw error;
  }
}

function registerAssetUploadRoute(app: Hono, deps: StorageSyncRouteDependencies): void {
  app.put(
    "/storage-sync/sessions/:sessionId/assets/:assetId",
    deps.limiter,
    deps.requireAuth,
    (c) => uploadAssetChunk(deps, c),
  );
}

function registerSqlPlanRoutes(app: Hono, deps: StorageSyncRouteDependencies): void {
  app.post(
    "/storage-sync/sessions/:sessionId/sql/plan",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await readSession(deps, c);
      if (!session) return sessionNotFound(c);
      try {
        const parsed = await safeReadHonoJson(c, sqlPlanBodySchema);
        if (parsed === null) {
          return c.json(
            {
              error: "Invalid JSON body",
              code: "invalid_sql_stream",
            },
            400,
          );
        }
        if (!parsed.success) {
          return c.json(
            {
              error: z.prettifyError(parsed.error),
              code: "invalid_sql_stream",
            },
            400,
          );
        }
        return c.json(await deps.planSql(session, parsed.data));
      } catch (error) {
        if (error instanceof StorageSyncSqlError) {
          return respondSqlError(c, toServerError(error));
        }
        throw error;
      }
    },
  );
  app.get(
    "/storage-sync/sessions/:sessionId/sql/plan",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await readSession(deps, c);
      if (!session) return sessionNotFound(c);
      try {
        return c.json(deps.getSqlPlan(session));
      } catch (error) {
        if (error instanceof StorageSyncSqlError) {
          return respondSqlError(c, toServerError(error));
        }
        throw error;
      }
    },
  );
}

async function uploadSqlChunk(
  deps: StorageSyncRouteDependencies,
  c: Context,
): Promise<Response> {
  const session = await readSession(deps, c);
  if (!session) return sessionNotFound(c);
  const contentType = c.req.header("content-type") ?? "";
  if (
    contentType.split(";")[0].trim().toLowerCase() !==
    "application/octet-stream"
  ) {
    return c.json(
      { error: "Content-Type must be application/octet-stream" },
      415,
    );
  }
  let body: Buffer;
  try {
    body = await collectChunkBody(c.req.raw, deps.chunkSizeBytes);
  } catch (error) {
    if (toServerError(error).type === "entity.too.large") {
      return c.json(
        {
          error: "Request payload exceeds the configured 100mb limit",
          code: "payload_too_large",
        },
        413,
      );
    }
    throw error;
  }
  try {
    return c.json(
      await deps.writeSqlChunk(
        session,
        Number(c.req.query("offset")),
        body,
      ),
    );
  } catch (error) {
    if (error instanceof StorageSyncSqlError) {
      return respondSqlError(c, toServerError(error));
    }
    throw error;
  }
}

function registerSqlUploadRoute(app: Hono, deps: StorageSyncRouteDependencies): void {
  app.put(
    "/storage-sync/sessions/:sessionId/sql",
    deps.limiter,
    deps.requireAuth,
    (c) => uploadSqlChunk(deps, c),
  );
  app.post(
    "/storage-sync/sessions/:sessionId/sql/validate",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await readSession(deps, c);
      if (!session) return sessionNotFound(c);
      try {
        return c.json(await deps.validateSql(session));
      } catch (error) {
        if (error instanceof StorageSyncSqlError) {
          return respondSqlError(c, toServerError(error));
        }
        throw error;
      }
    },
  );
}

function registerPreflightRoute(app: Hono, deps: StorageSyncRouteDependencies): void {
  app.post(
    "/storage-sync/sessions/:sessionId/finalize/preflight",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await readSession(deps, c);
      if (!session) return sessionNotFound(c);
      try {
        return c.json(await deps.preflightFinalize(session));
      } catch (error) {
        if (error instanceof StorageSyncFinalizeError) {
          return c.json(
            {
              error: toServerError(error).message,
              code: readErrorCode(error),
            },
            error.code === "target_changed" ? 409 : 400,
          );
        }
        if (error instanceof StorageSyncAssetError) {
          return respondAssetError(c, toServerError(error));
        }
        if (error instanceof StorageSyncSqlError) {
          return respondSqlError(c, toServerError(error));
        }
        throw error;
      }
    },
  );
}

function registerFinalizeRoute(app: Hono, deps: StorageSyncRouteDependencies): void {
  app.post(
    "/storage-sync/sessions/:sessionId/finalize",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await readSession(deps, c);
      if (!session) return sessionNotFound(c);
      if (session.status === "finalized" && session.finalizedResult) {
        return c.json(session.finalizedResult);
      }
      try {
        return c.json(await deps.finalizeSync(session));
      } catch (error) {
        if (error instanceof StorageSyncFinalizeError) {
          return respondFinalizeError(c, toServerError(error));
        }
        if (error instanceof StorageSyncRecoveryError) {
          return c.json(
            {
              error: toServerError(error).message,
              code: readErrorCode(error),
            },
            500,
          );
        }
        if (error instanceof StorageSyncAssetError) {
          return respondAssetError(c, toServerError(error));
        }
        if (error instanceof StorageSyncSqlError) {
          return respondSqlError(c, toServerError(error));
        }
        throw error;
      }
    },
  );
}

function registerDeleteRoute(app: Hono, deps: StorageSyncRouteDependencies): void {
  app.delete(
    "/storage-sync/sessions/:sessionId",
    deps.limiter,
    deps.requireAuth,
    (c) => {
      const session = deps.getRawSession(c.req.param("sessionId"));
      if (!session) return sessionNotFound(c);
      deps.cancelSession(session.id);
      return c.body(null, 204);
    },
  );
}

/** Builds the storage-sync routes. 저장소 동기화 라우트를 만듭니다. */
export function createStorageSyncRoutes(deps: StorageSyncRouteDependencies) {
  const app = new Hono();
  registerSessionRoutes(app, deps);
  registerAssetPlanRoutes(app, deps);
  registerAssetUploadRoute(app, deps);
  registerSqlPlanRoutes(app, deps);
  registerSqlUploadRoute(app, deps);
  registerPreflightRoute(app, deps);
  registerFinalizeRoute(app, deps);
  registerDeleteRoute(app, deps);
  return app;
}

export type StorageSyncRoutes = ReturnType<typeof createStorageSyncRoutes>;
