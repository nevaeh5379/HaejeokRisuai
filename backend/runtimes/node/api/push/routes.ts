import { Hono, type MiddlewareHandler } from "hono";
import type { LegacyObject } from "../../serverTypes.ts";

/**
 * Dependencies the push notification routes reach through accessors. The
 * subscription payloads are validated by the manager, so they pass through
 * untouched.
 * 푸시 알림 라우트가 접근기를 통해 도달하는 의존성입니다. 구독 페이로드는
 * 매니저가 검증하므로 건드리지 않고 통과합니다.
 */
export interface PushRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** VAPID keys, generated on first use. 최초 사용 시 생성되는 VAPID 키입니다. */
  ensureVapidKeys: () => Promise<{ publicKey: string }>;
  /** Adds or updates one subscription. 하나의 구독을 추가하거나 갱신합니다. */
  updateSubscription: (body: unknown) => LegacyObject;
  /** Removes one subscription. 하나의 구독을 제거합니다. */
  removeSubscription: (body: unknown) => LegacyObject;
  /** Closes the manager after a subscription change. 구독 변경 후 매니저를
   * 종료합니다. */
  close: () => Promise<void>;
}

/**
 * Builds the push notification routes (VAPID key, subscriptions).
 * 푸시 알림 라우트(VAPID 키, 구독)를 만듭니다.
 *
 * @param deps - Middleware and manager accessors. 미들웨어와 매니저
 *   접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createPushRoutes(deps: PushRouteDependencies) {
  const app = new Hono();

  app.get(
    "/push/vapid-public-key",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const keys = await deps.ensureVapidKeys();
      return c.json({ publicKey: keys.publicKey });
    },
  );

  app.post("/push/subscriptions", deps.limiter, deps.requireAuth, async (c) => {
    const body = await c.req.json().catch(() => undefined);
    const result = deps.updateSubscription(body);
    if (result.error) {
      return c.json(result, 400);
    }
    await deps.close();
    return c.json(result);
  });

  app.delete("/push/subscriptions", deps.limiter, deps.requireAuth, async (c) => {
    const body = await c.req.json().catch(() => undefined);
    const result = deps.removeSubscription(body);
    if (result.error) {
      return c.json(result, 400);
    }
    await deps.close();
    return c.json(result);
  });

  return app;
}

export type PushRoutes = ReturnType<typeof createPushRoutes>;