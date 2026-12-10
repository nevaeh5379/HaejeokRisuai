import { Hono, type MiddlewareHandler } from "hono";

/** Dependencies for the storage RPC route. 저장소 RPC 라우트의 의존성입니다. */
export interface StorageRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  fetch: (request: Request) => Promise<Response>;
}

/**
 * Builds the storage RPC route group.
 * 저장소 RPC 라우트 그룹을 만듭니다.
 *
 * @param deps - Limiter, auth, and storage fetch handler. 제한기·인증·저장소
 *   fetch 핸들러입니다.
 * @returns Route app mounted under `/api/v1`. `/api/v1` 아래에 마운트되는
 *   라우트 앱입니다.
 */
export function createStorageRoutes(deps: StorageRouteDependencies) {
  const app = new Hono();
  app.all(
    "/api/v1/*",
    deps.limiter,
    deps.requireAuth,
    async (c) => await deps.fetch(c.req.raw),
  );
  return app;
}

export type StorageRoutes = ReturnType<typeof createStorageRoutes>;
