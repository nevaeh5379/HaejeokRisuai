import type { MiddlewareHandler } from "hono";

/**
 * Options of the fixed-window rate limiter, mirroring the express-rate-limit
 * configuration the express routes use.
 * express 라우트가 쓰는 express-rate-limit 설정을 미러링하는 고정 창 속도
 * 제한 옵션입니다.
 */
export interface HonoRateLimitOptions {
  /** Window length in milliseconds. 밀리초 단위 창 길이입니다. */
  windowMs: number;
  /** Maximum requests allowed per window per key. 키당 창 허용 최대 요청 수입니다. */
  max: number;
  /** JSON body sent with the 429 response. 429 응답과 함께 보내는 JSON 본문입니다. */
  message: { error: string };
  /** Requests exempt from counting, such as static content. 정적 콘텐츠처럼
   * 카운팅에서 제외되는 요청입니다. */
  skip?: (request: { method?: string; path?: string }) => boolean;
  /** Client identity used as the counting key. 카운팅 키로 쓰는 클라이언트
   * 식별자입니다. */
  keyGenerator?: (request: { ip?: string }) => string;
}

/** One fixed window of counted requests. 카운팅된 요청들의 하나의 고정 창입니다. */
interface RateLimitWindow {
  count: number;
  resetAt: number;
}

/** Requests between lazy sweeps of expired windows. 만료된 창의 지연 스윕
 * 사이에 처리되는 요청 수입니다. */
const SWEEP_INTERVAL = 1000;

/**
 * Builds a fixed-window rate limiter middleware for the Hono app.
 *
 * The counting key falls back to the bridged Node request's express `ip`,
 * which already honours the configured trust proxy, then to the raw socket
 * address. Headers follow the express-rate-limit standard-header naming so
 * clients observe the same contract after the migration.
 * Hono 앱용 고정 창 속도 제한 미들웨어를 만듭니다. 카운팅 키는 이미 설정된
 * trust proxy를 반영하는 브리지된 Node 요청의 express `ip`를 쓰고, 다음으로
 * 원시 소켓 주소를 씁니다. 헤더는 마이그레이션 후 클라이언트가 같은 계약을
 * 관찰하도록 express-rate-limit 표준 헤더 이름을 따릅니다.
 *
 * @param options - Window, limit, and skip configuration. 창, 제한, 건너뛰기
 *   설정입니다.
 * @returns The middleware to mount on a route group. 라우트 그룹에 마운트할
 *   미들웨어입니다.
 */
export function createHonoRateLimiter(
  options: HonoRateLimitOptions,
): MiddlewareHandler {
  const windows = new Map<string, RateLimitWindow>();
  let requestsSinceSweep = 0;

  return async (c, next) => {
    const method = c.req.method;
    const path = c.req.path;
    if (options.skip?.({ method, path })) return next();

    const bindings = c.env as
      | { nodeRequest?: { ip?: string; socket?: { remoteAddress?: string } } }
      | undefined;
    const key = options.keyGenerator
      ? options.keyGenerator({ ip: bindings?.nodeRequest?.ip })
      : (bindings?.nodeRequest?.ip ??
        bindings?.nodeRequest?.socket?.remoteAddress ??
        "unknown");

    const now = Date.now();
    let window = windows.get(key);
    if (!window || now >= window.resetAt) {
      window = { count: 0, resetAt: now + options.windowMs };
      windows.set(key, window);
    }
    window.count += 1;

    // Bounded memory: expired windows are swept lazily so the map cannot grow
    // without bound on long-running servers.
    // 한정 메모리: 만료된 창은 지연 스윕으로 정리되므로, 장시간 실행되는
    // 서버에서 맵이 무한히 커질 수 없습니다.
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

    if (window.count > options.max) {
      return c.json(options.message, 429);
    }
    await next();
  };
}