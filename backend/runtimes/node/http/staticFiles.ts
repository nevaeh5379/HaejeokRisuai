import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import type { Stats } from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import type { Context, MiddlewareHandler } from "hono";

const HASHED_ASSET_EXTENSIONS = new Set([
  "js",
  "css",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "woff",
  "woff2",
  "ttf",
  "eot",
  "wasm",
  "ico",
  "json",
  "map",
]);

const HASH_SEGMENT_REGEX = /^[a-zA-Z0-9_-]+$/;

/**
 * Checks whether a static file name contains an immutable content hash suffix.
 * 정적 파일 이름에 불변 콘텐츠 해시 접미사가 포함되어 있는지 확인함.
 */
function isHashedAssetPath(fileName: string): boolean {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = fileName.slice(dot + 1);
  if (!HASHED_ASSET_EXTENSIONS.has(ext)) return false;
  const stem = fileName.slice(0, dot);
  let dash = stem.indexOf("-");
  while (dash !== -1) {
    const hash = stem.slice(dash + 1);
    if (hash.length >= 8 && HASH_SEGMENT_REGEX.test(hash)) return true;
    dash = stem.indexOf("-", dash + 1);
  }
  return false;
}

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

/** Paths always delegated to the next handler. 다음 핸들러로 항상 위임하는 경로. */
function isPassthroughPath(requestPath: string): boolean {
  return (
    requestPath === "/" ||
    requestPath === "" ||
    requestPath.startsWith("/api/") ||
    requestPath.startsWith("/proxy") ||
    requestPath.startsWith("/v1/")
  );
}

/** Cache-Control value for a resolved asset path. 해석된 자산 경로의 Cache-Control 값. */
function cacheControlFor(resolvedPath: string, fileName: string): string {
  if (
    resolvedPath.includes(`${path.sep}assets${path.sep}`) ||
    isHashedAssetPath(fileName)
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

/** Whether an `If-None-Match` header covers the etag. `If-None-Match` 헤더가 etag를 포함하는지 여부. */
function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
  return (ifNoneMatch ?? "")
    .split(",")
    .map((value) => value.trim())
    .includes(etag);
}

/** File stats for the resolved path, or null on failure. 해석된 경로의 stat (실패 시 null). */
async function statFile(resolvedPath: string): Promise<Stats | null> {
  try {
    return await fs.stat(resolvedPath);
  } catch {
    return null;
  }
}

/** Resolved static asset candidate. 해석된 정적 자산 후보. */
interface ResolvedAsset {
  readonly resolvedPath: string;
  readonly stats: Stats;
}

/** Resolves a request path to a readable asset, or null. 요청 경로를 읽을 수 있는 자산으로 해석한다 (없으면 null). */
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

/** Decodes a request path, returning null on failure. 요청 경로를 디코딩한다 (실패 시 null). */
function decodePath(requestPath: string): string | null {
  try {
    return decodeURIComponent(requestPath);
  } catch {
    return null;
  }
}

/** Wraps a Node byte source into a Web `ReadableStream`. Node 바이트 소스를 Web `ReadableStream`으로 감싼다. */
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

/** Streams the asset, gzipping when the client accepts gzip. 클라이언트가 gzip을 수용하면 압축해 스트리밍한다. */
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
 * Creates Hono middleware for built frontend assets.
 * 빌드된 프론트엔드 자산용 Hono 미들웨어를 생성한다.
 *
 * @param distDir - Built frontend directory. 빌드된 프론트엔드 디렉터리.
 * @returns Hono static file middleware. Hono 정적 파일 미들웨어.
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