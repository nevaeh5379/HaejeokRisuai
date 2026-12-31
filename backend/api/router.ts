import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { z } from "zod";
import type { RealtimeDatabaseChangeEvent } from "../../shared/protocol/src/realtimeEvents.ts";
import type { SqlCommit } from "../../shared/protocol/src/sqlCommit.ts";
import type {
  DriverConfig,
  DriverPlatform,
  StorageDriverRegistry,
} from "../../shared/storage/src/driverSpi.ts";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";
import { storageTrpcRouter } from "./trpc/router.ts";

/** Base HTTP path where the storage tRPC router is mounted. 저장소 tRPC 라우터가 마운트되는 기본 HTTP 경로. */
export const STORAGE_TRPC_ENDPOINT = "/api/v1/trpc";

/**
 * Runtime dependencies for the platform-agnostic backend API router.
 * 플랫폼 중립 백엔드 API 라우터의 런타임 의존성.
 */
export interface BackendApiContext {
  platform: DriverPlatform;
  drivers: StorageDriverRegistry;
  /** Returns the currently active storage instance, or `null` if none is configured. */
  getStorage: () => ISqlStorage | null;
  /** Replaces the active storage instance (e.g. after `/api/v1/drivers/:id/activate`). */
  setStorage: (next: ISqlStorage) => Promise<void> | void;
  /** Optional typed observer invoked after every storage mutation procedure. 모든 저장소 변경 프로시저 이후 호출되는 선택적 타입 관찰자. */
  onMutation?: (
    event: RealtimeDatabaseChangeEvent,
    revision: number | null,
    sourceClientId: string | null,
  ) => void;
  /** Optional typed observer invoked after every `root.commit` procedure. 모든 `root.commit` 프로시저 이후 호출되는 선택적 타입 관찰자. */
  onCommit?: (
    commit: SqlCommit,
    revision: number,
    sourceClientId: string | null,
  ) => void;
}

/** Platform-agnostic Web Standard API router interface. 플랫폼 중립 Web 표준 API 라우터 인터페이스. */
export interface BackendApiRouter {
  fetch(request: Request): Promise<Response>;
}

const driverConfigSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);

const driverActionBodySchema = z.strictObject({
  config: driverConfigSchema.optional(),
});

function jsonResponse(data: object, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function defaultErrorCode(status: number): string {
  if (status === 404) return "NotFound";
  if (status === 503) return "ServiceUnavailable";
  return "BadRequest";
}

function errorResponse(
  message: string,
  status = 400,
  code = defaultErrorCode(status),
): Response {
  return jsonResponse({ error: message, code }, status);
}

async function parseDriverConfig(request: Request): Promise<DriverConfig> {
  const text = await request.text();
  if (!text) return {};
  const parsed = driverActionBodySchema.safeParse(JSON.parse(text));
  return parsed.success && parsed.data.config ? parsed.data.config : {};
}

async function handleDriverAction(
  ctx: BackendApiContext,
  request: Request,
  driverId: string,
  action: string,
): Promise<Response> {
  const driver = ctx.drivers.get(driverId);
  if (!driver) {
    return errorResponse(`Storage driver not found: ${driverId}`, 404);
  }
  const config = await parseDriverConfig(request);
  if (driver.validateConfig) {
    const validation = driver.validateConfig(config);
    if (!validation.valid) {
      return errorResponse(
        validation.error ?? "Invalid driver configuration",
        400,
      );
    }
  }
  if (action === "test") {
    const result = await driver.testConnection(config);
    return jsonResponse(result, result.ok ? 200 : 400);
  }
  const nextStorage = await driver.createStorage(config);
  await ctx.setStorage(nextStorage);
  return jsonResponse({
    ok: true,
    driverId,
    revision: nextStorage.getRevision(),
  });
}

async function handleDriverRegistry(
  ctx: BackendApiContext,
  request: Request,
  pathname: string,
  method: string,
): Promise<Response | null> {
  if (method === "GET" && pathname === "/api/v1/drivers") {
    return jsonResponse({
      platform: ctx.platform,
      drivers: ctx.drivers.list(ctx.platform),
    });
  }
  const match = pathname.match(
    /^\/api\/v1\/drivers\/([^/]+)\/(test|activate)$/,
  );
  if (method !== "POST" || !match) return null;
  return handleDriverAction(
    ctx,
    request,
    decodeURIComponent(match[1]),
    match[2],
  );
}

async function handleStorageState(
  storage: ISqlStorage,
  pathname: string,
  method: string,
): Promise<Response | null> {
  if (method === "GET" && pathname === "/api/v1/storage/state") {
    return jsonResponse(await storage.getState());
  }
  if (method === "GET" && pathname === "/api/v1/storage/summary") {
    const summary = await storage.getStorageSyncSummary();
    return new Response(JSON.stringify(summary), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  return null;
}

function isTrpcPath(pathname: string): boolean {
  return (
    pathname === STORAGE_TRPC_ENDPOINT ||
    pathname.startsWith(`${STORAGE_TRPC_ENDPOINT}/`)
  );
}

/**
 * Creates a platform-agnostic Web Standard API router backed by tRPC for storage calls.
 * 저장소 호출에 tRPC를 사용하는 플랫폼 중립 Web 표준 API 라우터를 생성한다.
 *
 * @param ctx - Router runtime dependencies. 라우터 런타임 의존성.
 * @returns Web Standard fetch router. Web 표준 fetch 라우터.
 */
export function createBackendApiRouter(
  ctx: BackendApiContext,
): BackendApiRouter {
  return {
    async fetch(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url, "http://localhost");
        const pathname = url.pathname;
        const method = request.method.toUpperCase();
        const driverResponse = await handleDriverRegistry(
          ctx,
          request,
          pathname,
          method,
        );
        if (driverResponse) return driverResponse;

        if (isTrpcPath(pathname)) {
          return await fetchRequestHandler({
            endpoint: STORAGE_TRPC_ENDPOINT,
            req: request,
            router: storageTrpcRouter,
            allowMethodOverride: true,
            createContext: ({ req }) => ({
              getStorage: ctx.getStorage,
              sourceClientId: req.headers.get("x-risu-client-id"),
              onMutation: ctx.onMutation,
              onCommit: ctx.onCommit,
            }),
          });
        }

        const storage = ctx.getStorage();
        if (!storage) {
          return errorResponse("No active storage driver configured", 503);
        }
        const stateResponse = await handleStorageState(
          storage,
          pathname,
          method,
        );
        if (stateResponse) return stateResponse;
        return errorResponse(`Not found: ${method} ${pathname}`, 404);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const name = error instanceof Error ? error.name : "Error";
        return jsonResponse({ error: message, code: name }, 500);
      }
    },
  };
}
