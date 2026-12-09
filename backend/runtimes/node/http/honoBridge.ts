import type { Env, Hono } from "hono";
import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
  NextFunction,
} from "express";
import { requestOrigin, sendWebResponse, toWebRequest } from "./fetchBridge.ts";

/**
 * Bindings the bridge injects into every Hono request, so migrated handlers
 * can read the untouched Node request (express `ip`, socket address, TLS
 * state) that the Web `Request` does not carry, and write streaming
 * responses (archives, server-sent events) straight to the Node response.
 * 브릿지가 모든 Hono 요청에 주입하는 바인딩입니다. 이전된 핸들러가 Web
 * `Request`가 갖지 않는 원본 Node 요청(express `ip`, 소켓 주소, TLS
 * 상태)을 읽을 수 있고, 아카이브·서버 전송 이벤트처럼 스트리밍 응답을 원본
 * Node 응답에 직접 쓸 수 있게 합니다.
 */
export interface HonoBridgeBindings {
  nodeRequest: ExpressRequest;
  nodeResponse: ExpressResponse;
  /** The express chain's next, for handlers that delegate errors the way
   * the express handlers did. 에러를 위임하는 핸들러를 위해 express 체인의
   * next입니다. */
  next: NextFunction;
}

/**
 * Marks the Node response as written by the handler itself, so the bridge
 * does not send the returned placeholder on top of the streamed body.
 * 핸들러가 원본 Node 응답을 직접 기록했음을 표시하므로, 브리지는
 * 스트리밍된 본문 위에 반환된 자리표시자를 추가로 보내지 않습니다.
 *
 * @param res - Node response the handler wrote to. 핸들러가 기록한 Node
 *   응답입니다.
 */
export function markHonoResponseHandled(res: ExpressResponse): void {
  (res as { honoHandled?: boolean }).honoHandled = true;
}

/**
 * Converts an express request into a Web `Request` for the Hono app.
 *
 * The express body parsers run before the bridge, so an already parsed body
 * is re-serialized instead of streaming a consumed request body. The full
 * original URL is kept because the bridge is mounted under a path prefix
 * while Hono routes are registered with their full paths.
 * express 요청을 Hono 앱용 Web `Request`로 변환합니다. express 본문 파서는
 * 브릿지 앞에 실행되므로, 이미 파싱된 본문은 소비된 요청 본문을 스트리밍하는
 * 대신 직렬화해 다시 보냅니다. 브릿지는 경로 접두사 아래에 마운트되는 반면
 * Hono 라우트는 전체 경로로 등록되므로 전체 원본 URL이 유지됩니다.
 *
 * @param req - Incoming express request. 들어오는 express 요청입니다.
 * @returns A Web `Request` carrying the same target, headers, and body.
 *   같은 대상, 헤더, 본문을 가진 Web `Request`입니다.
 */
function toBridgedWebRequest(req: ExpressRequest): Request {
  const target = String(req.originalUrl || req.url || "/");
  const url = new URL(target, requestOrigin(req));

  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
      continue;
    }
    headers.set(name, value);
  }

  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return new Request(url, { method, headers });
  }

  if (req.body !== undefined && req.body !== null) {
    const body =
      typeof req.body === "string"
        ? req.body
        : Buffer.isBuffer(req.body)
          ? new Uint8Array(req.body)
          : JSON.stringify(req.body);
    return new Request(url, { method, headers, body });
  }

  return toWebRequest(req);
}

/**
 * Builds the express middleware that dispatches one request to the Hono app
 * and writes its Web `Response` back to the Node response stream.
 *
 * The bridge terminates the response: `next()` is only called when the Hono
 * dispatch fails before any header is written, so the express error handler
 * keeps mapping unexpected failures.
 * 하나의 요청을 Hono 앱에 디스패치하고 그 Web `Response`를 Node 응답 스트림에
 * 기록하는 express 미들웨어를 만듭니다. 브릿지는 응답을 종료합니다: `next()`는
 * Hono 디스패치가 헤더가 쓰기되기 전에 실패한 경우에만 호출되므로, 예기치 않은
 * 실패는 express 에러 핸들러가 계속 매핑합니다.
 *
 * @param app - The root Hono application. 루트 Hono 애플리케이션입니다.
 * @returns Express middleware to mount under the migrated path prefix.
 *   이전된 경로 접두사 아래에 마운트할 express 미들웨어입니다.
 */
export function createHonoBridge<E extends Env>(
  app: Hono<E>,
): (
  req: ExpressRequest,
  res: ExpressResponse,
  next: NextFunction,
) => Promise<void> {
  return async (req, res, next) => {
    try {
      const request = toBridgedWebRequest(req);
      const response = await app.fetch(request, {
        nodeRequest: req,
        nodeResponse: res,
        next,
      });
      // A streaming handler writes the response itself and returns the
      // placeholder; sending it too would truncate or double the body.
      // 스트리밍 핸들러는 응답을 자신이 쓰고 자리표시자를 반환하므로, 그것도
      // 보내면 본문이 잘리거나 중복됩니다.
      if ((res as { honoHandled?: boolean }).honoHandled) return;
      await sendWebResponse(res, response);
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      next(error);
    }
  };
}
/**
 * Marks the bridged response as handled and returns the placeholder a
 * streaming handler gives back to Hono. The bridge sees the mark and skips
 * sending the placeholder on top of the already written body.
 * 브리지된 응답을 처리됨으로 표시하고, 스트리밍 핸들러가 Hono에 돌려줄
 * 자리표시자를 반환합니다. 브리지는 표시를 보고 이미 기록된 본문 위에
 * 자리표시자를 보내는 것을 건너뜁니다.
 *
 * @param c - Hono context carrying the bridged bindings. 브리지된 바인딩을
 *   가진 Hono 컨텍스트입니다.
 * @returns The placeholder response to return from the handler. 핸들러에서
 *   반환할 자리표시자 응답입니다.
 */
export function respondHandled(c: {
  env: { nodeResponse: ExpressResponse };
}): Response {
  markHonoResponseHandled(c.env.nodeResponse);
  return new Response(null, { status: 200 });
}
