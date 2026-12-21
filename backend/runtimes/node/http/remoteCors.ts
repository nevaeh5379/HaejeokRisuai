import { cors } from "hono/cors";
import type { MiddlewareHandler } from "hono";

/**
 * Creates the CORS middleware for the Node API routes.
 * Node API 라우트용 CORS 미들웨어를 생성한다.
 *
 * @returns Hono CORS middleware. Hono CORS 미들웨어.
 */
function createRemoteCorsMiddleware(): MiddlewareHandler {
  return cors({
    origin: (origin) => origin,
    allowMethods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: [
      "accept",
      "cache-control",
      "content-encoding",
      "content-type",
      "file-path",
      "if-none-match",
      "last-event-id",
      "risu-auth",
      "x-risu-backup-upload-token",
      "x-risu-client-id",
    ],
    exposeHeaders: ["content-length", "content-type", "etag"],
    maxAge: 600,
  });
}

export { createRemoteCorsMiddleware };
