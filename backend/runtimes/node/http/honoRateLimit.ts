import type { MiddlewareHandler } from "hono";
import { getClientAddress } from "./clientAddress.ts";

/**
 * Options of the fixed-window rate limiter.
 * 고정 창 속도 제한 옵션입니다.
 */
export interface HonoRateLimitOptions {
  /** Window length in milliseconds. 밀리초 단위 창 길이입니다. */
  windowMs: number;
  /** Maximum requests allowed per window per key. 키당 창 허용 최대 요청 수입니다. */
  max: number;
  /** JSON body sent with the 429 response. 429 응답과 함께 보내는 JSON 본문입니다. */
  message: { error: string };
  /** Requests exempt from counting. 카운팅에서 제외되는 요청입니다. */
  skip?: (request: { method?: string; path?: string }) => boolean;
}

interface RateLimitWindow {
  count: number;
  resetAt: number;
}

const SWEEP_INTERVAL = 1000;

/**
 * Builds a fixed-window Hono rate limiter keyed by the trusted client address.
 * 신뢰된 클라이언트 주소를 키로 하는 고정 창 Hono 속도 제한기를 만듭니다.
 *
 * @param options - Window, limit, and skip configuration. 창, 제한, 건너뛰기
 *   설정입니다.
 * @returns Hono middleware. Hono 미들웨어입니다.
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
