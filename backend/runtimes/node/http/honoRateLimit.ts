import type { MiddlewareHandler } from "hono";
import { getClientAddress } from "./clientAddress.ts";

/**
 * Options for the fixed-window rate limiter.
 * 고정 창 속도 제한기 옵션.
 */
export interface HonoRateLimitOptions {
  /** Window length in milliseconds. 창 길이(ms). */
  windowMs: number;
  /** Maximum requests allowed per window per key. 키당 창 허용 최대 요청 수. */
  max: number;
  /** JSON body sent with the 429 response. 429 응답 JSON 본문. */
  message: { error: string };
  /** Requests exempt from counting. 카운팅 제외 요청 판별 함수. */
  skip?: (request: { method?: string; path?: string }) => boolean;
}

interface RateLimitWindow {
  count: number;
  resetAt: number;
}

const SWEEP_INTERVAL = 1000;

/**
 * Builds a fixed-window Hono rate limiter keyed by client address.
 * 클라이언트 주소를 키로 하는 고정 창 Hono 속도 제한기를 생성한다.
 *
 * @param options - Window, limit, and skip configuration. 창, 제한, 제외 설정.
 * @returns Hono middleware. Hono 미들웨어.
 */
export function createHonoRateLimiter(
  options: HonoRateLimitOptions,
): MiddlewareHandler {
  const windows = new Map<string, RateLimitWindow>();
  let requestsSinceSweep = 0;
  const clientKey = (c: Parameters<MiddlewareHandler>[0]): string =>
    getClientAddress(c) || "unknown";

  return async (c, next) => {
    if (options.skip?.({ method: c.req.method, path: c.req.path })) {
      return next();
    }

    const now = Date.now();
    const key = clientKey(c);
    let window = windows.get(key);
    if (!window || now >= window.resetAt) {
      window = { count: 0, resetAt: now + options.windowMs };
      windows.set(key, window);
    }
    window.count += 1;

    if (++requestsSinceSweep >= SWEEP_INTERVAL) {
      requestsSinceSweep = 0;
      for (const [entryKey, entry] of windows) {
        if (now >= entry.resetAt) windows.delete(entryKey);
      }
    }

    c.header("RateLimit-Limit", String(options.max));
    c.header(
      "RateLimit-Policy",
      `${options.max};w=${Math.ceil(options.windowMs / 1000)}`,
    );
    c.header(
      "RateLimit-Remaining",
      String(Math.max(0, options.max - window.count)),
    );
    c.header(
      "RateLimit-Reset",
      String(Math.max(0, Math.ceil((window.resetAt - now) / 1000))),
    );

    if (window.count > options.max) return c.json(options.message, 429);
    await next();
  };
}
