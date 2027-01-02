import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { PostgresPayloadError } from "../../../../../drivers/common/storageErrors.ts";
import { safeReadHonoJson } from "../../boundaries/httpJson.ts";
import { toServerError } from "../../http/serverError.ts";
import type {
  PrimaryStorageFailure,
  PrimaryStorageRuntime,
} from "../../serverTypes.ts";
import type {
  DbConfigResponse,
  PostgresConfigResponse,
  ReplacePostgresConfigParams,
} from "../../storage/storageRuntime.ts";

/**
 * Dependencies for the postgres-config routes.
 * postgres-config 라우트의 의존성.
 */
export interface PostgresConfigRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  isManagedByEnvironment: () => boolean;
  isSecureConfigRequest: (c: Context) => boolean;
  hasActiveLocalBackupImport: () => boolean;
  getConfigResponse: () => Promise<PostgresConfigResponse>;
  getRuntime: () => PrimaryStorageRuntime;
  getConnectionString: () => string;
  getPoolMax: () => number;
  normalizePoolMax: (value: number | string) => number;
  validateConnectionString: (value: string) => void;
  replaceConfiguration: (
    params: ReplacePostgresConfigParams,
  ) => Promise<DbConfigResponse>;
  createFailure: (error: Error) => PrimaryStorageFailure;
}

const postgresConfigBodySchema = z.strictObject({
  enabled: z.boolean(),
  connectionString: z.string().optional(),
  poolMax: z.union([z.number(), z.string()]).optional(),
});

function configGuard(
  deps: PostgresConfigRouteDependencies,
  c: Context,
): Response | null {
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
  return null;
}

async function applyPostgresConfig(
  deps: PostgresConfigRouteDependencies,
  c: Context,
): Promise<Response> {
  const parsed = await safeReadHonoJson(c, postgresConfigBodySchema);
  if (parsed === null) {
    return c.json(
      {
        error: "Invalid JSON body",
        code: "invalid_postgres_configuration",
      },
      400,
    );
  }
  if (!parsed.success) {
    return c.json(
      {
        error: z.prettifyError(parsed.error),
        code: "invalid_postgres_configuration",
      },
      400,
    );
  }
  const body = parsed.data;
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
  const connectionString = body.connectionString?.trim()
    ? body.connectionString.trim()
    : deps.getConnectionString();
  const poolMax = deps.normalizePoolMax(body.poolMax ?? deps.getPoolMax());
  deps.validateConnectionString(connectionString);
  await deps.replaceConfiguration({ connectionString, poolMax });
  return c.json({ success: true, ...(await deps.getConfigResponse()) });
}

function configFailure(
  deps: PostgresConfigRouteDependencies,
  c: Context,
  error: Error,
): Response {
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

function registerConfigRoute(
  app: Hono,
  deps: PostgresConfigRouteDependencies,
): void {
  app.post("/postgres-config", deps.limiter, deps.requireAuth, async (c) => {
    const guard = configGuard(deps, c);
    if (guard) return guard;
    try {
      return await applyPostgresConfig(deps, c);
    } catch (error) {
      return configFailure(deps, c, toServerError(error));
    }
  });
}

/**
 * Builds the postgres-config routes bound to the node server storage.
 * 노드 서버 저장소를 연결한 postgres-config 라우트를 생성한다.
 */
export function createPostgresConfigRoutes(
  deps: PostgresConfigRouteDependencies,
) {
  const app = new Hono();
  app.get("/postgres-config", deps.limiter, deps.requireAuth, async (c) =>
    c.json(await deps.getConfigResponse()),
  );
  registerConfigRoute(app, deps);
  return app;
}

export type PostgresConfigRoutes = ReturnType<
  typeof createPostgresConfigRoutes
>;
