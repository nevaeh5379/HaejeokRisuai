import { Hono, type Context, type MiddlewareHandler } from "hono";
import { PostgresPayloadError } from "../../../../../drivers/common/storageErrors.ts";
import { toServerError } from "../../http/serverError.ts";
import type { LegacyObject } from "../../serverTypes.ts";

/**
 * Dependencies the postgres-config routes reach through accessors. The
 * payload validation helpers stay on the server side and are injected, so
 * the route keeps the original error bodies exactly.
 * postgres-config 라우트가 접근기를 통해 도달하는 의존성입니다. 페이로드
 * 검증 헬퍼는 서버 측에 남고 주입되므로, 라우트가 원래 에러 본문을
 * 그대로 유지합니다.
 */
export interface PostgresConfigRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** Whether the vendor is pinned by environment variables. 벤더가 환경
   * 변수로 고정되었는지 여부입니다. */
  isManagedByEnvironment: () => boolean;
  /** Whether the request arrives over a trusted transport. 요청이 신뢰된
   * 전송으로 도착했는지 여부입니다. */
  isSecureConfigRequest: (c: Context) => boolean;
  /** Whether a local backup import is active. 로컬 백업 가져오기가 활성인지
   * 여부입니다. */
  hasActiveLocalBackupImport: () => boolean;
  /** Current postgres configuration snapshot. 현재 postgres 설정
   * 스냅샷입니다. */
  getConfigResponse: () => Promise<LegacyObject>;
  /** Runtime snapshot reported with failures. 실패와 함께 보고되는 런타임
   * 스냅샷입니다. */
  getRuntime: () => LegacyObject;
  /** Configured connection string. 설정된 연결 문자열입니다. */
  getConnectionString: () => string;
  /** Configured pool size. 설정된 풀 크기입니다. */
  getPoolMax: () => number;
  /** Normalizes one pool size value. 하나의 풀 크기 값을 정규화합니다. */
  normalizePoolMax: (value: unknown) => number;
  /** Validates one connection string, throwing on invalid input. 하나의
   * 연결 문자열을 검증하며, 올바르지 않으면 예외를 던집니다. */
  validateConnectionString: (value: string) => void;
  /** Replaces the primary storage configuration. 프라이머리 저장소 설정을
   * 교체합니다. */
  replaceConfiguration: (params: {
    connectionString: string;
    poolMax: number;
  }) => Promise<LegacyObject>;
  /** Builds the failure payload reported with 502. 502와 함께 보고되는
   * 실패 페이로드를 만듭니다. */
  createFailure: (error: unknown) => LegacyObject;
}

/**
 * Builds the postgres-config routes with the node server's storage bound to
 * them. The body keeps the express validation flow verbatim: the manual
 * checks and the payload error class produce the original response bodies.
 * 노드 서버의 저장소를 연결해 postgres-config 라우트를 만듭니다. 본문은
 * express 검증 흐름을 그대로 유지합니다: 수동 검사와 페이로드 에러 클래스가
 * 원래 응답 본문을 만듭니다.
 *
 * @param deps - Middleware and storage accessors. 미들웨어와 저장소
 *   접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createPostgresConfigRoutes(
  deps: PostgresConfigRouteDependencies,
) {
  const app = new Hono();

  app.get(
    "/postgres-config",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(await deps.getConfigResponse()),
  );

  app.post(
    "/postgres-config",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      if (deps.isManagedByEnvironment()) {
        return c.json(
          {
            error: "PostgreSQL is managed by server environment variables",
            code: "postgres_environment_managed",
          },
          403,
        );
      }
      if (!deps.isSecureConfigRequest(c)) {
        return c.json(
          {
            error:
              "PostgreSQL configuration changes require HTTPS or a localhost connection",
            code: "postgres_secure_transport_required",
          },
          403,
        );
      }
      if (deps.hasActiveLocalBackupImport()) {
        return c.json(
          {
            error: "Database storage cannot change during a local backup import",
            code: "local_backup_import_active",
          },
          409,
        );
      }

      try {
        const body = (await c.req
          .json()
          .catch(() => undefined)) as LegacyObject | undefined;
        if (typeof body?.enabled !== "boolean") {
          throw new PostgresPayloadError("enabled must be a boolean");
        }

        if (!body.enabled) {
          return c.json(
            {
              error:
                "SQL storage cannot be disabled because it is the application source of truth",
              code: "storage_disable_not_supported",
            },
            400,
          );
        }
        const connectionString =
          typeof body?.connectionString === "string" &&
          body.connectionString.trim()
            ? body.connectionString.trim()
            : deps.getConnectionString();
        const poolMax = deps.normalizePoolMax(
          body.poolMax ?? deps.getPoolMax(),
        );
        deps.validateConnectionString(connectionString);
        await deps.replaceConfiguration({ connectionString, poolMax });
        return c.json({
          success: true,
          ...(await deps.getConfigResponse()),
        });
      } catch (error) {
        if (error instanceof PostgresPayloadError) {
          return c.json(
            {
              error: toServerError(error).message,
              code: "invalid_postgres_configuration",
            },
            400,
          );
        }
        const failure = deps.createFailure(toServerError(error));
        return c.json(
          {
            error: failure.message,
            code: "storage_connection_failed",
            failure,
            runtime: deps.getRuntime(),
          },
          502,
        );
      }
    },
  );

  return app;
}

export type PostgresConfigRoutes = ReturnType<
  typeof createPostgresConfigRoutes
>;