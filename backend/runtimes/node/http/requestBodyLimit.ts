import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { isLocalBackupImportUploadPath } from "./localBackupRequestRouting.ts";

const DEFAULT_LIMIT_BYTES = 100 * 1024 * 1024;
const DEFAULT_POSTGRES_LIMIT = "1gb";
const UNIT_MULTIPLIERS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
};

/**
 * Parses a human-readable byte size.
 * 사람이 읽는 바이트 크기를 파싱합니다.
 */
function parseByteSize(value: string, fallback: number): number {
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(value.trim());
  if (!match) return fallback;
  const amount = Number(match[1]);
  const unit = (match[2] || "b").toLowerCase();
  const multiplier = UNIT_MULTIPLIERS[unit] || 1;
  return Math.floor(amount * multiplier);
}

/**
 * Applies the general and storage-RPC body limits while leaving the custom
 * streaming upload routes untouched.
 * 커스텀 스트리밍 업로드 라우트는 건드리지 않고 일반 요청과 저장소 RPC 본문
 * 한도를 적용합니다.
 *
 * @returns Hono body-limit middleware. Hono 본문 한도 미들웨어입니다.
 */
export function createRequestBodyLimitMiddleware(): MiddlewareHandler {
  const postgresLimitLabel =
    process.env.RISU_POSTGRES_JSON_BODY_LIMIT || DEFAULT_POSTGRES_LIMIT;
  const storageLimit = parseByteSize(postgresLimitLabel, 1024 * 1024 * 1024);

  const normalLimit = bodyLimit({
    maxSize: DEFAULT_LIMIT_BYTES,
    onError: (c) =>
      c.json(
        {
          error: "Request payload exceeds the configured 100mb limit",
          code: "payload_too_large",
        },
        413,
      ),
  });
  const storageRpcLimit = bodyLimit({
    maxSize: storageLimit,
    onError: (c) =>
      c.json(
        {
          error: `PostgreSQL JSON payload exceeds the configured ${postgresLimitLabel} limit`,
          code: "payload_too_large",
        },
        413,
      ),
  });

  return async (c, next) => {
    const requestPath = c.req.path;
    const streamingUpload =
      (c.req.method === "POST" && requestPath === "/api/write-bulk") ||
      (c.req.method === "PUT" && isLocalBackupImportUploadPath(requestPath)) ||
      (c.req.method === "PUT" &&
        /^\/api\/storage-sync\/sessions\/[^/]+\/(?:assets\/[^/]+|sql)$/.test(
          requestPath,
        ));
    if (streamingUpload) return next();

    if (
      c.req.method === "POST" &&
      (requestPath === "/api/v1/storage/rpc" ||
        requestPath === "/api/v1/storage/rpc/batch")
    ) {
      return storageRpcLimit(c, next);
    }
    return normalLimit(c, next);
  };
}
