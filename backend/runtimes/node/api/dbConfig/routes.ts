import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { StoragePayloadError } from "../../../../../drivers/common/storageErrors.ts";
import {
  dbConfigTestRequestSchema,
  dbConfigUpdateRequestSchema,
  type DbConfigResponse,
  type DbConfigTestRequest,
  type DbConfigUpdateRequest,
} from "./schema.ts";

type DbConfigSnapshot = Omit<DbConfigResponse, "success">;
type StorageFailure = NonNullable<DbConfigResponse["runtime"]["error"]>;

export type DbConfigRouteDependencies = {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  isSecureConfigRequest: (c: Context) => boolean;
  isManagedByEnvironment: () => boolean;
  isStorageConfigured: () => boolean;
  hasActiveLocalBackupImport: () => boolean;
  getRuntime: () => DbConfigResponse["runtime"];
  getConfig: () => Promise<DbConfigSnapshot>;
  replaceConfiguration: (body: DbConfigUpdateRequest) => Promise<DbConfigSnapshot>;
  retryConnection: () => Promise<void>;
  testConnection: (
    body: DbConfigTestRequest,
  ) => Promise<{ success: boolean; error?: string }>;
  describeError: (error: unknown) => string;
  createFailure: (error: unknown) => StorageFailure;
};

/**
 * Parses the JSON body with a schema, returning a 400 response when invalid.
 * JSON 본문을 스키마로 파싱하고, 올바르지 않으면 400 응답을 반환합니다.
 */
async function readJson<S extends z.ZodType>(
  c: Context,
  schema: S,
): Promise<z.infer<S> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success
    ? parsed.data
    : c.json({ error: z.prettifyError(parsed.error) }, 400);
}

/**
 * Builds the `/api/db-config` routes with the node server's storage bound to it.
 *
 * Middleware is attached per route instead of `use("*")`: a sub-app wildcard
 * leaks into sibling mounts of the root app, so a wildcard here would guard
 * every other migrated route group too.
 * 노드 서버의 저장소를 연결해 `/api/db-config` 라우트를 만듭니다. 미들웨어는
 * `use("*")` 대신 라우트 단위에 연결됩니다: 서브 앱 와일드카드는 루트 앱의
 * 형제 마운트로 새어 나가므로, 여기 와일드카드는 다른 모든 마이그레이션된
 * 라우트 그룹까지 보호해 버립니다.
 */
export function createDbConfigRoutes(deps: DbConfigRouteDependencies) {
  const app = new Hono();

  app.get(
    "/db-config",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(await deps.getConfig()),
  );

  app.post("/db-config", deps.limiter, deps.requireAuth, async (c) => {
    if (deps.isManagedByEnvironment()) {
      return c.json(
        {
          error: "Database storage is managed by server environment variables",
          code: "storage_environment_managed",
        },
        403,
      );
    }
    if (!deps.isSecureConfigRequest(c)) {
      return c.json(
        {
          error: "DB configuration changes require HTTPS or a localhost connection",
          code: "secure_transport_required",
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

    const body = await readJson(c, dbConfigUpdateRequestSchema);
    if (body instanceof Response) return body;

    try {
      const config = await deps.replaceConfiguration(body);
      return c.json({ success: true, ...config });
    } catch (error) {
      if (error instanceof StoragePayloadError) {
        return c.json(
          { error: deps.describeError(error), code: "invalid_db_configuration" },
          400,
        );
      }
      const failure = deps.createFailure(error);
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
  });

  app.post(
    "/db-config/test",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
    if (!deps.isSecureConfigRequest(c)) {
      return c.json(
        {
          error: "DB configuration test requires HTTPS or a localhost connection",
          code: "secure_transport_required",
        },
        403,
      );
    }

    const body = await readJson(c, dbConfigTestRequestSchema);
    if (body instanceof Response) return body;

    try {
      return c.json(await deps.testConnection(body));
    } catch (error) {
      return c.json({ success: false, error: deps.describeError(error) });
    }
  });

  app.post(
    "/db-config/retry",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
    if (!deps.isStorageConfigured()) {
      return c.json(
        {
          error: "SQL storage is not configured",
          code: "storage_unconfigured",
          runtime: deps.getRuntime(),
        },
        409,
      );
    }

    try {
      await deps.retryConnection();
      return c.json({ success: true, ...(await deps.getConfig()) });
    } catch (error) {
      const failure = deps.createFailure(error);
      return c.json(
        {
          error: failure.message,
          code: "storage_connection_failed",
          runtime: deps.getRuntime(),
        },
        503,
      );
    }
  });

  return app;
}

export type DbConfigRoutes = ReturnType<typeof createDbConfigRoutes>;
