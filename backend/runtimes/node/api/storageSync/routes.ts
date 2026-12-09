import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Request as BaseRequest } from "express";
import {
  StorageSyncRevisionConflictError,
  StorageSyncValidationError,
} from "../../sync/storageSync.ts";
import { StorageSyncAssetError } from "../../sync/storageSyncStaging.ts";
import { StorageSyncSqlError } from "../../sync/storageSyncSqlStaging.ts";
import { StorageSyncFinalizeError } from "../../sync/storageSyncFinalize.ts";
import { StorageSyncRecoveryError } from "../../sync/storageSyncRecovery.ts";
import { toServerError } from "../../http/serverError.ts";
import type { HonoBridgeBindings } from "../../http/honoBridge.ts";
import type { LegacyObject, ServerError } from "../../serverTypes.ts";

/**
 * Dependencies the storage-sync routes reach through accessors. Session
 * hydration, staging stores, and the finalize orchestration stay on the
 * server side; the module keeps the HTTP flow and error mapping verbatim.
 * 저장소 동기화 라우트가 접근기를 통해 도달하는 의존성입니다. 세션 하이드레이션,
 * 스테이징 저장소, finalize 오케스트레이션은 서버 측에 남고, 모듈은 HTTP
 * 흐름과 에러 매핑을 그대로 유지합니다.
 */
export interface StorageSyncRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** Current sync summary for the active storage. 활성 저장소의 현재 동기화
   * 요약입니다. */
  getSummary: () => Promise<LegacyObject>;
  /** Creates one sync session. 하나의 동기화 세션을 생성합니다. */
  createSession: (input: {
    direction: unknown;
    expectedRevision: unknown;
    peerRevision: unknown;
    summary: LegacyObject;
  }) => LegacyObject;
  /** Hydrates and returns one session. 하나의 세션을 하이드레이션하여
   * 반환합니다. */
  getSyncSession: (sessionId: string) => Promise<LegacyObject | null | undefined>;
  /** Returns one raw session without hydration. 하이드레이션 없이 하나의
   * 원본 세션을 반환합니다. */
  getRawSession: (sessionId: string) => LegacyObject | undefined;
  /** Persists and cancels one deleted session. 하나의 삭제된 세션을
   * 영속화하고 취소합니다. */
  cancelSession: (sessionId: string) => void;
  /** Plans one asset upload. 하나의 자산 업로드를 계획합니다. */
  planAssets: (session: LegacyObject, assets: unknown) => Promise<LegacyObject>;
  /** Returns one planned asset upload. 계획된 자산 업로드를 반환합니다. */
  getAssetPlan: (session: LegacyObject) => LegacyObject;
  /** Writes one asset chunk. 하나의 자산 청크를 씁니다. */
  writeAssetChunk: (
    session: LegacyObject,
    assetId: string,
    offset: number,
    body: Buffer,
  ) => Promise<LegacyObject>;
  /** Plans one SQL upload. 하나의 SQL 업로드를 계획합니다. */
  planSql: (session: LegacyObject, body: unknown) => Promise<LegacyObject>;
  /** Returns one planned SQL upload. 계획된 SQL 업로드를 반환합니다. */
  getSqlPlan: (session: LegacyObject) => LegacyObject;
  /** Writes one SQL chunk. 하나의 SQL 청크를 씁니다. */
  writeSqlChunk: (
    session: LegacyObject,
    offset: number,
    body: Buffer,
  ) => Promise<LegacyObject>;
  /** Validates one staged SQL upload. 스테이징된 SQL 업로드를 검증합니다. */
  validateSql: (session: LegacyObject) => Promise<LegacyObject>;
  /** Preflights one finalize. 하나의 finalize를 사전 점검합니다. */
  preflightFinalize: (session: LegacyObject) => Promise<LegacyObject>;
  /** Runs one finalize with the server-side orchestration. 서버 측
   * 오케스트레이션으로 하나의 finalize를 실행합니다. */
  finalizeSync: (session: LegacyObject) => Promise<LegacyObject>;
  /** Raw chunk size limit in bytes. 바이트 단위 원본 청크 한도입니다. */
  chunkSizeBytes: number;
}

/**
 * Maps one storage-sync asset error to its response, keeping the status
 * table the express helper used.
 * express 헬퍼가 쓰던 상태 표를 유지하며 하나의 저장소 동기화 자산 에러를
 * 응답으로 매핑합니다.
 */
function respondAssetError(c: Context, error: ServerError): Response {
  const code = error.code || "storage_sync_asset_error";
  const status =
    code === "offset_mismatch" || code === "asset_upload_in_progress"
      ? 409
      : code === "too_many_uploads"
        ? 429
        : code === "asset_checksum_mismatch"
          ? 422
          : 400;
  return c.json(
    { error: toServerError(error).message, code },
    status as ContentfulStatusCode,
  );
}

/**
 * Maps one storage-sync SQL error to its response, keeping the status table
 * and the optional record index the express helper produced.
 * express 헬퍼가 만들던 상태 표와 선택적 레코드 인덱스를 유지하며 하나의
 * 저장소 동기화 SQL 에러를 응답으로 매핑합니다.
 */
function respondSqlError(c: Context, error: ServerError): Response {
  const code = error.code || "storage_sync_sql_error";
  const validationError =
    code.startsWith("invalid_sql_") ||
    code === "unsupported_sql_record" ||
    code === "unterminated_sql_record" ||
    code === "sql_record_too_large" ||
    code === "sql_record_count_mismatch" ||
    code === "sql_source_revision_mismatch";
  const status =
    code === "offset_mismatch" ||
      code === "sql_upload_in_progress" ||
      code === "assets_not_ready" ||
      code === "sql_not_ready"
      ? 409
      : code === "sql_checksum_mismatch" || validationError
        ? 422
        : 400;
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
  return c.json(body, status as ContentfulStatusCode);
}

/**
 * Maps one storage-sync finalize error to its response, keeping the status
 * table and the optional current revision the express helper produced.
 * express 헬퍼가 만들던 상태 표와 선택적 현재 리비전을 유지하며 하나의
 * 저장소 동기화 finalize 에러를 응답으로 매핑합니다.
 */
function respondFinalizeError(c: Context, error: ServerError): Response {
  const code = error.code || "storage_sync_finalize_error";
  const status =
    code === "finalize_in_progress"
      ? 423
      : code === "target_changed" ||
          code === "source_revision_mismatch" ||
          code === "sql_not_ready" ||
          code === "assets_not_ready"
        ? 409
        : code === "invalid_finalize_session"
          ? 400
          : 500;
  const body: { error: string; code: string; currentRevision?: number } = {
    error: toServerError(error).message,
    code,
  };
  if (Number.isSafeInteger(error.currentRevision)) {
    body.currentRevision = error.currentRevision;
  }
  return c.json(body, status as ContentfulStatusCode);
}

/**
 * Collects the raw request body up to the configured chunk limit, throwing
 * the express payload-too-large error type when it overflows.
 * 설정된 청크 한도까지 원본 요청 본문을 수집하며, 초과하면 express
 * 페이로드-너무- 큼 에러 타입을 던집니다.
 */
async function collectChunkBody(
  req: BaseRequest,
  limitBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > limitBytes) {
      const error = new Error("request entity too large") as ServerError;
      error.type = "entity.too.large";
      throw error;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * Builds the storage-sync routes (summary, sessions, asset and SQL staging,
 * finalize) with the node server's stores bound to them. Raw chunk uploads
 * read the bridged Node request stream directly, mirroring the express
 * chunk parser without buffering it twice.
 * 노드 서버의 저장소를 연결해 저장소 동기화 라우트(요약, 세션, 자산 및 SQL
 * 스테이징, finalize)를 만듭니다. 원본 청크 업로드는 express 청크 파서를
 * 미러링하되 본문을 두 번 버퍼링하지 않고, 브리지된 원본 Node 요청 스트림을
 * 직접 읽습니다.
 *
 * @param deps - Middleware and store accessors. 미들웨어와 저장소
 *   접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createStorageSyncRoutes(deps: StorageSyncRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  app.get(
    "/storage-sync/summary",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(await deps.getSummary()),
  );

  app.post(
    "/storage-sync/sessions",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        const summary = await deps.getSummary();
        const body = (await c.req
          .json()
          .catch(() => undefined)) as LegacyObject | undefined;
        const session = deps.createSession({
          direction: body?.direction,
          expectedRevision: body?.expectedRevision,
          peerRevision: body?.peerRevision ?? null,
          summary,
        });
        return c.json(session, 201);
      } catch (error) {
        if (error instanceof StorageSyncRevisionConflictError) {
          return c.json(
            {
              error: toServerError(error).message,
              code: "revision_conflict",
              currentRevision: error.currentRevision,
            },
            409,
          );
        }
        if (error instanceof StorageSyncValidationError) {
          return c.json(
            {
              error: toServerError(error).message,
              code: "invalid_sync_session",
            },
            400,
          );
        }
        throw error;
      }
    },
  );

  app.get(
    "/storage-sync/sessions/:sessionId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
      return c.json(session);
    },
  );

  app.post(
    "/storage-sync/sessions/:sessionId/assets/plan",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
      try {
        const body = (await c.req
          .json()
          .catch(() => undefined)) as LegacyObject | undefined;
        return c.json(
          await deps.planAssets(session, body?.assets),
        );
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
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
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

  // Raw asset chunks mirror the express chunk parser: the content type must
  // be application/octet-stream and the body stays under the chunk limit.
  // 원본 자산 청크는 express 청크 파서를 미러링한다: content-type은
  // application/octet-stream여야 하고 본문은 청크 한도 이하여야 한다.
  app.put(
    "/storage-sync/sessions/:sessionId/assets/:assetId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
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
        body = await collectChunkBody(c.env.nodeRequest, deps.chunkSizeBytes);
      } catch (error) {
        if ((error as ServerError).type === "entity.too.large") {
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
          c.req.param("assetId"),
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
    },
  );

  app.post(
    "/storage-sync/sessions/:sessionId/sql/plan",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
      try {
        const body = await c.req.json().catch(() => undefined);
        return c.json(await deps.planSql(session, body));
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
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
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

  app.put(
    "/storage-sync/sessions/:sessionId/sql",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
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
        body = await collectChunkBody(c.env.nodeRequest, deps.chunkSizeBytes);
      } catch (error) {
        if ((error as ServerError).type === "entity.too.large") {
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
    },
  );

  app.post(
    "/storage-sync/sessions/:sessionId/sql/validate",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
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

  app.post(
    "/storage-sync/sessions/:sessionId/finalize/preflight",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
      try {
        return c.json(await deps.preflightFinalize(session));
      } catch (error) {
        if (error instanceof StorageSyncFinalizeError) {
          return c.json(
            {
              error: toServerError(error).message,
              code: error.code,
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

  app.post(
    "/storage-sync/sessions/:sessionId/finalize",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = await deps.getSyncSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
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
            { error: toServerError(error).message, code: error.code },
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

  app.delete(
    "/storage-sync/sessions/:sessionId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const session = deps.getRawSession(c.req.param("sessionId"));
      if (!session) {
        return c.json(
          { error: "Storage sync session not found or expired" },
          404,
        );
      }
      // Cleanup errors propagate to the root error mapping, like the
      // express next(error) did.
      // 정리 에러는 express의 next(error)와 마찬가지로 루트 에러 매핑으로
      // 전달된다.
      deps.cancelSession(session.id);
      return c.body(null, 204);
    },
  );

  return app;
}

export type StorageSyncRoutes = ReturnType<typeof createStorageSyncRoutes>;