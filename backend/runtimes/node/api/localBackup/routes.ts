import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { Request as BaseRequest, Response as NodeResponse } from "express";
import {
  respondHandled,
  type HonoBridgeBindings,
} from "../../http/honoBridge.ts";
import {
  isOctetStream as sharedIsOctetStream,
  normalizeAuthHeader,
} from "../../http/headerValues.ts";
import { toServerError } from "../../http/serverError.ts";
import type {
  LegacyObject,
  ServerError,
} from "../../serverTypes.ts";

/**
 * Dependencies the local backup routes reach through accessors. The import
 * and export services, the archive streaming, and the error reporters stay
 * on the server side; the module keeps the route flow verbatim.
 * 로컬 백업 라우트가 접근기를 통해 도달하는 의존성입니다. 가져오기/내보내기
 * 서비스, 아카이브 스트리밍, 에러 보고기는 서버 측에 남고, 모듈은 라우트
 * 흐름을 그대로 유지합니다.
 */
export interface LocalBackupRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** Creates one import job. 하나의 가져오기 작업을 생성합니다. */
  createImportJob: () => LegacyObject;
  /** Reports one import job's progress. 하나의 가져오기 작업 진행률을
   * 보고합니다. */
  importProgress: (jobId: string) => LegacyObject;
  /** Waits for one import job. 하나의 가져오기 작업을 기다립니다. */
  importWait: (jobId: string) => Promise<LegacyObject>;
  /** Authorizes a direct upload token. 직접 업로드 토큰을 승인합니다. */
  authorizeDirectUpload: (jobId: string, uploadToken: string) => boolean;
  /** Streams one uploaded file into the import. 하나의 업로드 파일을
   * 가져오기로 스트리밍합니다. */
  importStream: (
    jobId: string,
    req: BaseRequest,
    options: { totalBytes: number; sourceClientId?: string },
  ) => Promise<LegacyObject>;
  /** Appends one uploaded chunk. 하나의 업로드 청크를 추가합니다. */
  appendUploadChunk: (
    jobId: string,
    offset: number,
    req: BaseRequest,
    totalBytes: number,
  ) => Promise<LegacyObject>;
  /** Finalizes one uploaded file. 하나의 업로드 파일을 최종화합니다. */
  finalizeUpload: (
    jobId: string,
    options: { sourceClientId?: string },
  ) => Promise<LegacyObject>;
  /** Cancels one import job. 하나의 가져오기 작업을 취소합니다. */
  cancelImportJob: (jobId: string) => Promise<void>;
  /** Reports a known import error, returning whether it handled it. 알려진
   * 가져오기 에러를 보고하며, 처리했는지 여부를 반환합니다. */
  reportImportError: (res: NodeResponse, error: ServerError) => boolean;
  /** Creates one export job. 하나의 내보내기 작업을 생성합니다. */
  createExportJob: (query: {
    mode?: string;
    pageSize?: string;
    fragmentRecords?: string;
  }) => LegacyObject;
  /** Reports one export job's progress. 하나의 내보내기 작업 진행률을
   * 보고합니다. */
  exportProgress: (jobId: string) => LegacyObject;
  /** Waits for one export job and removes it. 하나의 내보내기 작업을 기다리고
   * 제거합니다. */
  exportWaitAndRemove: (jobId: string) => Promise<LegacyObject>;
  /** Streams one export archive to the Node response. 하나의 내보내기
   * 아카이브를 원본 Node 응답에 스트리밍합니다. */
  streamExport: (jobId: string, res: NodeResponse) => Promise<void>;
  /** Reports a known export error, returning whether it handled it. 알려진
   * 내보내기 에러를 보고하며, 처리했는지 여부를 반환합니다. */
  reportExportError: (res: NodeResponse, error: ServerError) => boolean;
  /** Creates one database-stream session. 하나의 데이터베이스 스트림 세션을
   * 생성합니다. */
  createDbStreamSession: () => Promise<LegacyObject>;
  /** Appends one record batch to a database-stream session. 하나의 레코드
   * 배치를 데이터베이스 스트림 세션에 추가합니다. */
  appendDbStreamRecords: (
    sessionId: string,
    body: unknown,
  ) => Promise<LegacyObject>;
  /** Finalizes one database-stream session. 하나의 데이터베이스 스트림
   * 세션을 최종화합니다. */
  finalizeDbStreamSession: (
    sessionId: string,
    manifest: unknown,
    sourceClientId: unknown,
  ) => Promise<LegacyObject>;
  /** Cleans up one database-stream session. 하나의 데이터베이스 스트림
   * 세션을 정리합니다. */
  cleanupDbStreamSession: (sessionId: string) => Promise<void>;
  /** Reports a known database-stream error, returning whether it handled
   * it. 알려진 데이터베이스 스트림 에러를 보고하며, 처리했는지 여부를
   * 반환합니다. */
  reportDbStreamError: (res: NodeResponse, error: ServerError) => boolean;
}

/**
 * Checks the request content type against application/octet-stream, like
 * express's req.is() did for these upload routes.
 * 이 업로드 라우트들에 대해 express의 req.is()가 하던 것과 같이 요청
 * content-type을 application/octet-stream과 대조합니다.
 */
function isOctetStream(c: Context): boolean {
  return sharedIsOctetStream(c.req.header("content-type"));
}

/**
 * Builds the local backup routes (database stream, import, and export) with
 * the node server's services bound to them. Upload routes read the raw
 * request stream from the bridged Node request; archive downloads stream
 * straight to the bridged Node response.
 * 노드 서버의 서비스를 연결해 로컬 백업 라우트(데이터베이스 스트림,
 * 가져오기, 내보내기)를 만듭니다. 업로드 라우트는 브리지된 원본 Node 요청에서
 * 원본 요청 스트림을 읽고, 아카이브 다운로드는 브리지된 원본 Node 응답에
 * 직접 스트리밍합니다.
 *
 * @param deps - Middleware and service accessors. 미들웨어와 서비스
 *   접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createLocalBackupRoutes(deps: LocalBackupRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  // ── 가져오기 (import) ─────────────────────────────────────────────────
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
        if (
          deps.reportImportError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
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
        if (
          deps.reportImportError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
      }
    },
  );

  // The direct upload route authorizes with its own upload token instead of
  // the shared auth middleware, exactly like the express route.
  // 직접 업로드 라우트는 공유 인증 미들웨어 대신 자체 업로드 토큰으로
  // 승인하며, express 라우트와 정확히 동일하다.
  app.put(
    "/local-backup/import/jobs/:jobId/file",
    deps.limiter,
    async (c) => {
      const nodeReq = c.env.nodeRequest;
      const nodeRes = c.env.nodeResponse;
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
      if (!isOctetStream(c)) {
        return c.json(
          {
            error: "Content-Type must be application/octet-stream",
            code: "invalid_content_type",
          },
          415,
        );
      }

      const declaredLength = Number.parseInt(
        String(nodeReq.headers["content-length"] ?? "0"),
        10,
      );
      const totalBytes =
        Number.isSafeInteger(declaredLength) && declaredLength > 0
          ? declaredLength
          : 0;

      try {
        return c.json(
          await deps.importStream(jobId, nodeReq, {
            totalBytes,
            sourceClientId: c.req.header("x-risu-client-id"),
          }),
        );
      } catch (error) {
        const serverError = toServerError(error);
        const message =
          error instanceof Error ? serverError.message : String(error);
        if (deps.reportImportError(nodeRes, serverError)) {
          return respondHandled(c);
        }
        return c.json(
          {
            error: message,
            code: serverError.code ?? "local_backup_import_failed",
          },
          400,
        );
      }
    },
  );

  app.put(
    "/local-backup/import/jobs/:jobId/chunks",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      if (!isOctetStream(c)) {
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
            c.env.nodeRequest,
            Number(c.req.query("totalBytes")),
          ),
        );
      } catch (error) {
        if (
          deps.reportImportError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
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
        if (
          deps.reportImportError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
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
        if (
          deps.reportImportError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
      }
    },
  );

  // ── 내보내기 (export) ─────────────────────────────────────────────────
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
        if (
          deps.reportExportError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
      }
    },
  );

  app.get(
    "/local-backup/export/jobs/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        return c.json(
          await deps.exportWaitAndRemove(c.req.param("jobId")),
        );
      } catch (error) {
        if (
          deps.reportExportError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
      }
    },
  );

  app.get(
    "/local-backup/export/:jobId",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const nodeRes = c.env.nodeResponse;
      const jobId = c.req.param("jobId");
      try {
        await deps.streamExport(jobId, nodeRes);
        // The service streamed the archive straight to the Node response.
        // 서비스가 아카이브를 원본 Node 응답에 직접 스트리밍했다.
        return respondHandled(c);
      } catch (error) {
        const serverError = toServerError(error);
        if (deps.reportExportError(nodeRes, serverError)) {
          return respondHandled(c);
        }
        const message =
          error instanceof Error ? serverError.message : String(error);
        console.error("[Local backup] Streaming export failed:", error);
        if (!nodeRes.headersSent) {
          return c.json({ error: message }, 500);
        }
        nodeRes.destroy(serverError);
        return respondHandled(c);
      }
    },
  );

  // ── 데이터베이스 스트림 (database-stream) ────────────────────────────
  app.post(
    "/local-backup/database-stream/sessions",
    deps.limiter,
    deps.requireAuth,
    async (c) =>
      // Creation errors propagate to the root error mapping, like the
      // express next(error) did.
      // 생성 에러는 express의 next(error)와 마찬가지로 루트 에러 매핑으로
      // 전달된다.
      c.json(await deps.createDbStreamSession()),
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
        if (
          deps.reportDbStreamError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
      }
    },
  );

  app.post(
    "/local-backup/database-stream/sessions/:sessionId/finalize",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        const body = (await c.req
          .json()
          .catch(() => undefined)) as LegacyObject | undefined;
        return c.json(
          await deps.finalizeDbStreamSession(
            c.req.param("sessionId"),
            body?.manifest,
            c.req.header("x-risu-client-id"),
          ),
        );
      } catch (error) {
        if (
          deps.reportDbStreamError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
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
        if (
          deps.reportDbStreamError(
            c.env.nodeResponse,
            toServerError(error),
          )
        ) {
          return respondHandled(c);
        }
        throw error;
      }
    },
  );

  return app;
}

export type LocalBackupRoutes = ReturnType<typeof createLocalBackupRoutes>;