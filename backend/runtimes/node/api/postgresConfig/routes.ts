import { Hono, type Context, type MiddlewareHandler } from "hono";
import { PostgresPayloadError } from "../../../../../drivers/common/storageErrors.ts";
import { toServerError } from "../../http/serverError.ts";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";
import type { LegacyObject } from "../../serverTypes.ts";

/**
 * Dependencies the postgres-config routes reach through accessors.
 * postgres-config 라우트가 접근기를 통해 도달하는 의존성입니다.
 */
export interface PostgresConfigRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  isManagedByEnvironment: () => boolean;
  isSecureConfigRequest: (c: Context) => boolean;
  hasActiveLocalBackupImport: () => boolean;
  getConfigResponse: () => Promise<LegacyObject>;
  getRuntime: () => LegacyObject;
  getConnectionString: () => string;
  getPoolMax: () => number;
  normalizePoolMax: (value: unknown) => number;
  validateConnectionString: (value: string) => void;
  replaceConfiguration: (params: {
    connectionString: string;
    poolMax: number;
  }) => Promise<LegacyObject>;
  createFailure: (error: unknown) => LegacyObject;
}

interface PostgresConfigBody {
  enabled: unknown;
  connectionString: unknown;
  poolMax: unknown;
}

function readBody(value: unknown): PostgresConfigBody {
  const parsed = parseJsonObject(value);
  return {
    enabled: parsed ? objectProperty(parsed, "enabled") : undefined,
    connectionString: parsed
      ? objectProperty(parsed, "connectionString")
      : undefined,
    poolMax: parsed ? objectProperty(parsed, "poolMax") : undefined,
  };
}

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
  const body = readBody(await c.req.json<unknown>().catch(() => undefined));
  if (typeof body.enabled !== "boolean") {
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
    typeof body.connectionString === "string" && body.connectionString.trim()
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
  error: unknown,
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
      error: String(objectProperty(failure, "message")),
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
      return configFailure(deps, c, error);
    }
  });
}

/**
 * Builds the postgres-config routes with the node server's storage bound to
 * them. 노드 서버의 저장소를 연결해 postgres-config 라우트를 만듭니다.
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
