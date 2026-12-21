import { Hono, type MiddlewareHandler } from "hono";
import type { PushSubscriptionResult } from "../../http/pushNotifications.ts";

/**
 * Dependencies for the push notification routes. Subscription payloads pass
 * through to the manager for validation.
 * 푸시 알림 라우트의 의존성. 구독 페이로드는 매니저 검증을 위해 그대로 전달한다.
 */
export interface PushRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어. */
  requireAuth: MiddlewareHandler;
  /** VAPID keys, generated on first use. 최초 사용 시 생성되는 VAPID 키. */
  ensureVapidKeys: () => Promise<{ publicKey: string }>;
  /** Adds or updates one subscription. 구독 하나를 추가하거나 갱신한다. */
  updateSubscription: (body: unknown) => PushSubscriptionResult;
  /** Removes one subscription. 구독 하나를 제거한다. */
  removeSubscription: (body: unknown) => PushSubscriptionResult;
  /** Closes the manager after a subscription change. 구독 변경 후 매니저를 종료한다. */
  close: () => Promise<void>;
}

/**
 * Builds the push notification routes (VAPID key, subscriptions).
 * 푸시 알림 라우트(VAPID 키, 구독)를 생성한다.
 *
 * @param deps - Middleware and manager accessors. 미들웨어와 매니저 접근기.
 * @returns Route app to mount under `/api`. `/api` 아래에 마운트할 라우트 앱.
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
    if ("error" in result) {
      return c.json(result, 400);
    }
    await deps.close();
    return c.json(result);
  });

  app.delete("/push/subscriptions", deps.limiter, deps.requireAuth, async (c) => {
    const body = await c.req.json().catch(() => undefined);
    const result = deps.removeSubscription(body);
    if ("error" in result) {
      return c.json(result, 400);
    }
    await deps.close();
    return c.json(result);
  });

  return app;
}

export type PushRoutes = ReturnType<typeof createPushRoutes>;