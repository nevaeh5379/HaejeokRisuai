import { Hono, type Context, type MiddlewareHandler } from "hono";
import { StoragePayloadError } from "../../../../../drivers/common/storageErrors.ts";
import { toServerError } from "../../boundaries/error.ts";
import { readHonoJsonOr400 } from "../../boundaries/httpJson.ts";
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
  describeError: (error: Error) => string;
  createFailure: (error: Error) => StorageFailure;
};

function registerUpdateRoute(app: Hono, deps: DbConfigRouteDependencies): void {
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
    const body = await readHonoJsonOr400(c, dbConfigUpdateRequestSchema);
    if (body instanceof Response) return body;
    try {
      const config = await deps.replaceConfiguration(body);
      return c.json({ success: true, ...config });
    } catch (error) {
      const serverError = toServerError(error);
      if (serverError instanceof StoragePayloadError) {
        return c.json(
          { error: deps.describeError(serverError), code: "invalid_db_configuration" },
          400,
        );
      }
      const failure = deps.createFailure(serverError);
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
}

function registerTestRoute(app: Hono, deps: DbConfigRouteDependencies): void {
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
      const body = await readHonoJsonOr400(c, dbConfigTestRequestSchema);
      if (body instanceof Response) return body;
      try {
        return c.json(await deps.testConnection(body));
      } catch (error) {
        return c.json({ success: false, error: deps.describeError(toServerError(error)) });
      }
    },
  );
}

function registerRetryRoute(app: Hono, deps: DbConfigRouteDependencies): void {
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
        const failure = deps.createFailure(toServerError(error));
        return c.json(
          {
            error: failure.message,
            code: "storage_connection_failed",
            runtime: deps.getRuntime(),
          },
          503,
        );
      }
    },
  );
}

/**
 * Builds the `/api/db-config` routes bound to the node server storage.
 * 노드 서버 저장소를 연결한 `/api/db-config` 라우트를 생성한다.
 */
export function createDbConfigRoutes(deps: DbConfigRouteDependencies) {
  const app = new Hono();
  app.get(
    "/db-config",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(await deps.getConfig()),
  );
  registerUpdateRoute(app, deps);
  registerTestRoute(app, deps);
  registerRetryRoute(app, deps);
  return app;
}

export type DbConfigRoutes = ReturnType<typeof createDbConfigRoutes>;
