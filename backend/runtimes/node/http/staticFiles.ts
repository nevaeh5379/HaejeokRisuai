import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Readable } from "node:stream";
import * as zlib from "node:zlib";
import type { MiddlewareHandler } from "hono";

const HASHED_ASSET_REGEX =
  /-[a-zA-Z0-9_-]{8,}\.(js|css|png|jpg|jpeg|gif|webp|svg|woff|woff2|ttf|eot|wasm|ico|json|map)$/;

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".json",
  ".svg",
  ".txt",
  ".wasm",
  ".map",
]);

const STATIC_MIME_TYPES: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

/**
 * Creates Hono middleware for the built frontend assets.
 * 빌드된 프론트엔드 자산을 위한 Hono 미들웨어를 만듭니다.
 *
 * @param distDir - Built frontend directory. 빌드된 프론트엔드 디렉터리입니다.
 * @returns Hono static file middleware. Hono 정적 파일 미들웨어입니다.
 */
export function createStaticFileMiddleware(distDir: string): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();

    const requestPath = c.req.path;
    if (
      requestPath === "/" ||
      requestPath === "" ||
      requestPath.startsWith("/api/") ||
      requestPath.startsWith("/proxy") ||
      requestPath.startsWith("/v1/")
    ) {
      return next();
    }

    let safePath: string;
    try {
      safePath = decodeURIComponent(requestPath);
    } catch {
      return next();
    }

    const resolvedPath = path.normalize(path.join(distDir, safePath));
    if (!isInside(distDir, resolvedPath)) return next();

    let stats;
    try {
      stats = await fs.stat(resolvedPath);
    } catch {
      return next();
    }
    if (!stats.isFile()) return next();

    const fileName = path.basename(resolvedPath);
    const extension = path.extname(fileName).toLowerCase();
    if (
      resolvedPath.includes(`${path.sep}assets${path.sep}`) ||
      HASHED_ASSET_REGEX.test(fileName)
    ) {
      c.header("Cache-Control", "public, max-age=31536000, immutable");
    } else if (
      fileName.endsWith(".html") ||
      fileName === "sw.js" ||
      fileName === "manifest.json"
    ) {
      c.header("Cache-Control", "no-cache, must-revalidate");
    } else {
      c.header("Cache-Control", "public, max-age=86400");
    }

    const etag = `"${stats.mtimeMs.toString(36)}-${stats.size.toString(36)}"`;
    c.header("ETag", etag);
    const ifNoneMatch = c.req.header("if-none-match") ?? "";
    if (
      ifNoneMatch
        .split(",")
        .map((value) => value.trim())
        .includes(etag)
    ) {
      return c.body(null, 304);
    }
    if (STATIC_MIME_TYPES[extension]) {
      c.header("Content-Type", STATIC_MIME_TYPES[extension]);
    }
    if (c.req.method === "HEAD") return c.body(null, 200);

    const fileStream = fsSync.createReadStream(resolvedPath);
    const acceptEncoding = c.req.header("accept-encoding") ?? "";
    const canGzip =
      COMPRESSIBLE_EXTENSIONS.has(extension) &&
      stats.size >= 1024 &&
      /(^|,|\s)gzip(\s|,|;|$)/i.test(acceptEncoding);

    if (canGzip) {
      c.header("Content-Encoding", "gzip");
      c.header("Vary", "Accept-Encoding");
      const gzipStream = zlib.createGzip({ level: 6 });
      fileStream.on("error", (error) => gzipStream.destroy(error));
      return c.body(
        Readable.toWeb(fileStream.pipe(gzipStream)) as ReadableStream,
      );
    }

    c.header("Content-Length", String(stats.size));
    return c.body(Readable.toWeb(fileStream) as ReadableStream);
  };
}
