import type { MiddlewareHandler } from "hono";

/**
 * Collects the optional route guards in limiter-first order without assertions.
 * 단언 없이 선택적 라우트 보호 미들웨어를 limiter 우선 순서로 모으는 함수.
 *
 * @param auth - Authentication middleware. 인증 미들웨어.
 * @param limiter - Rate-limit middleware. 속도 제한 미들웨어.
 * @returns Guards to apply with `app.use`. `app.use`에 적용할 보호 미들웨어 목록.
 */
export function executorRouteGuards(
  auth?: MiddlewareHandler,
  limiter?: MiddlewareHandler,
): MiddlewareHandler[] {
  const guards: MiddlewareHandler[] = [];
  if (limiter) guards.push(limiter);
  if (auth) guards.push(auth);
  return guards;
}