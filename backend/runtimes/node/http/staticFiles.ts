import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import type { Stats } from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import type { Context, MiddlewareHandler } from "hono";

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

/** Paths that are always delegated to the next handler. 다음 핸들러에
 * 항상 위임되는 경로입니다. */
function isPassthroughPath(requestPath: string): boolean {
  return (
    requestPath === "/" ||
    requestPath === "" ||
    requestPath.startsWith("/api/") ||
    requestPath.startsWith("/proxy") ||
    requestPath.startsWith("/v1/")
  );
}

/** Cache-Control value for a resolved asset path. 해석된 자산 경로의
 * Cache-Control 값입니다. */
function cacheControlFor(resolvedPath: string, fileName: string): string {
  if (
    resolvedPath.includes(`${path.sep}assets${path.sep}`) ||
    HASHED_ASSET_REGEX.test(fileName)
  ) {
    return "public, max-age=31536000, immutable";
  }
  if (
    fileName.endsWith(".html") ||
    fileName === "sw.js" ||
    fileName === "manifest.json"
  ) {
    return "no-cache, must-revalidate";
  }
  return "public, max-age=86400";
}

/** Whether an If-None-Match header already covers the etag. If-None-Match
 * 헤더가 이미 etag를 포함하는지 여부입니다. */
function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
  return (ifNoneMatch ?? "")
    .split(",")
    .map((value) => value.trim())
    .includes(etag);
}

/** Stats for the resolved path, or null when the file cannot be stat'ed.
 * 해석된 경로의 stat, 파일을 stat할 수 없으면 null입니다. */
async function statFile(resolvedPath: string): Promise<Stats | null> {
  try {
    return await fs.stat(resolvedPath);
  } catch {
    return null;
  }
}

/** A resolved static asset candidate. 해석된 정적 자산 후보입니다. */
interface ResolvedAsset {
  readonly resolvedPath: string;
  readonly stats: Stats;
}

/** Resolves a request path to a readable asset, or null. 요청 경로를
 * 읽을 수 있는 자산으로 해석하고, 없으면 null을 반환합니다. */
async function loadStaticAsset(
  distDir: string,
  requestPath: string,
): Promise<ResolvedAsset | null> {
  const safePath = decodePath(requestPath);
  if (safePath === null) return null;
  const resolvedPath = path.normalize(path.join(distDir, safePath));
  if (!isInside(distDir, resolvedPath)) return null;
  const stats = await statFile(resolvedPath);
  if (stats === null || !stats.isFile()) return null;
  return { resolvedPath, stats };
}

/** Decodes a request path, returning null when decoding fails. 디코딩에
 * 실패하면 null을 반환하는 요청 경로 디코딩입니다. */
function decodePath(requestPath: string): string | null {
  try {
    return decodeURIComponent(requestPath);
  } catch {
    return null;
  }
}

/** Wraps a node byte source into the global ReadableStream shape. node 바이트
 * 소스를 전역 ReadableStream 형태로 감쌉니다. */
function byteStreamFrom(
  source: AsyncIterable<Uint8Array>,
): ReadableStream<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel(reason) {
      await iterator.return?.(reason);
    },
  });
}

/** Streams the asset, gzipping it when the client accepts gzip. 클라이언트가
 * gzip을 받으면 자산을 스트리밍하면서 gzip합니다. */
function streamAsset(
  c: Context,
  resolvedPath: string,
  extension: string,
  size: number,
): Response {
  const fileStream = fsSync.createReadStream(resolvedPath);
  const acceptEncoding = c.req.header("accept-encoding") ?? "";
  const canGzip =
    COMPRESSIBLE_EXTENSIONS.has(extension) &&
    size >= 1024 &&
    /(^|,|\s)gzip(\s|,|;|$)/i.test(acceptEncoding);

  if (canGzip) {
    c.header("Content-Encoding", "gzip");
    c.header("Vary", "Accept-Encoding");
    const gzipStream = zlib.createGzip({ level: 6 });
    fileStream.on("error", (error) => gzipStream.destroy(error));
    return c.body(byteStreamFrom(fileStream.pipe(gzipStream)));
  }

  c.header("Content-Length", String(size));
  return c.body(byteStreamFrom(fileStream));
}

/**
 * Creates Hono middleware for the built frontend assets.
 빌드된 프론트엔드 자산을 위한 Hono 미들웨어를 만듭니다.
 *
 * @param distDir - Built frontend directory. 빌드된 프론트엔드 디렉터리입니다.
 * @returns Hono static file middleware. Hono 정적 파일 미들웨어입니다.
 */
export function createStaticFileMiddleware(distDir: string): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    if (isPassthroughPath(c.req.path)) return next();

    const asset = await loadStaticAsset(distDir, c.req.path);
    if (asset === null) return next();
    const { resolvedPath, stats } = asset;

    const fileName = path.basename(resolvedPath);
    const extension = path.extname(fileName).toLowerCase();
    c.header("Cache-Control", cacheControlFor(resolvedPath, fileName));

    const etag = `"${stats.mtimeMs.toString(36)}-${stats.size.toString(36)}"`;
    c.header("ETag", etag);
    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }

    const contentType = STATIC_MIME_TYPES[extension];
    if (contentType) c.header("Content-Type", contentType);
    if (c.req.method === "HEAD") return c.body(null, 200);

    return streamAsset(c, resolvedPath, extension, stats.size);
  };
}