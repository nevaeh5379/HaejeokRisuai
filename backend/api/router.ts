//TODO Files requiring code review
import type {
  DriverPlatform,
  StorageDriverRegistry,
} from "../../shared/storage/src/driverSpi.ts";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";

/** Context provided to the platform-agnostic backend API router. */
export interface BackendApiContext {
  readonly platform: DriverPlatform;
  readonly drivers: StorageDriverRegistry;
  getStorage: () => ISqlStorage | null;
  setStorage: (storage: ISqlStorage) => Promise<void> | void;
}

/** Platform-agnostic Web Standard HTTP request handler. */
export interface BackendApiRouter {
  fetch(request: Request): Promise<Response>;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

async function readJsonBody<T = Record<string, unknown>>(
  request: Request,
): Promise<T> {
  const text = await request.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

/**
 * Creates a platform-agnostic Web Standard (`Request -> Response`) API router
 * that serves driver management and {@link ISqlStorage} operations identically
 * across Node HTTP servers, Web Workers, Tauri, and Android.
 *
 * @param ctx - Runtime context supplying the driver registry and active storage handle.
 * @returns A {@link BackendApiRouter} exposing `fetch(request)`.
 */
export function createBackendApiRouter(
  ctx: BackendApiContext,
): BackendApiRouter {
  async function handleStorageRpc(
    storage: ISqlStorage,
    domain: string,
    method: string,
    args: unknown[],
  ): Promise<unknown> {
    if (domain === "root") {
      const fn = (storage as unknown as Record<string, unknown>)[method];
      if (typeof fn !== "function") {
        throw new Error(`Unknown storage method: ${method}`);
      }
      return (fn as (...a: unknown[]) => unknown).apply(storage, args);
    }

    const parts = domain.split(".");
    let target: unknown = storage;
    for (const part of parts) {
      if (target && typeof target === "object" && part in target) {
        target = (target as Record<string, unknown>)[part];
      } else {
        throw new Error(`Unknown storage domain: ${domain}`);
      }
    }

    const fn =
      target && typeof target === "object"
        ? (target as Record<string, unknown>)[method]
        : undefined;
    if (typeof fn !== "function") {
      throw new Error(`Unknown storage method: ${domain}.${method}`);
    }
    return (fn as (...a: unknown[]) => unknown).apply(target, args);
  }

  return {
    async fetch(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url, "http://localhost");
        const pathname = url.pathname;
        const method = request.method.toUpperCase();

        // ── Driver Registry API ──────────────────────────────────────
        if (method === "GET" && pathname === "/api/v1/drivers") {
          return jsonResponse({
            platform: ctx.platform,
            drivers: ctx.drivers.list(ctx.platform),
          });
        }

        const driverActionMatch = pathname.match(
          /^\/api\/v1\/drivers\/([^/]+)\/(test|activate)$/,
        );
        if (method === "POST" && driverActionMatch) {
          const driverId = decodeURIComponent(driverActionMatch[1]);
          const action = driverActionMatch[2];
          const driver = ctx.drivers.get(driverId);
          if (!driver) {
            return errorResponse(`Storage driver not found: ${driverId}`, 404);
          }

          const body = await readJsonBody<{ config?: Record<string, unknown> }>(
            request,
          );
          const config = body.config ?? {};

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

        // ── Storage Lifecycle & Unified Domain RPC ───────────────────
        const storage = ctx.getStorage();
        if (!storage) {
          return errorResponse("No active storage driver configured", 503);
        }

        if (method === "GET" && pathname === "/api/v1/storage/state") {
          return jsonResponse(await storage.getState());
        }

        if (method === "GET" && pathname === "/api/v1/storage/summary") {
          return jsonResponse(await storage.getStorageSyncSummary());
        }

        if (method === "POST" && pathname === "/api/v1/storage/rpc") {
          const body = await readJsonBody<{
            domain?: string;
            method?: string;
            args?: unknown[];
          }>(request);

          if (!body.domain || !body.method) {
            return errorResponse("domain and method are required", 400);
          }

          const rawArgs = Array.isArray(body.args) ? body.args : [];
          const decodedArgs = rawArgs.map((arg) =>
            arg &&
            typeof arg === "object" &&
            !Array.isArray(arg) &&
            (arg as { __type?: unknown }).__type === "undefined"
              ? undefined
              : arg,
          );

          const result = await handleStorageRpc(
            storage,
            body.domain,
            body.method,
            decodedArgs,
          );

          if (result === undefined) {
            return jsonResponse({ __type: "undefined" });
          }

          if (result instanceof Map) {
            return jsonResponse({
              __type: "Map",
              entries: Array.from(result.entries()),
            });
          }

          return jsonResponse({ result });
        }

        return errorResponse(`Not found: ${method} ${pathname}`, 404);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const name = error instanceof Error ? error.name : "Error";
        const status =
          name === "PostgresRevisionConflictError" ||
          name === "StorageRevisionConflictError"
            ? 409
            : name === "PostgresPayloadError" || name === "StoragePayloadError"
              ? 400
              : 500;
        return jsonResponse({ error: message, code: name }, status);
      }
    },
  };
}
